// ===== TaskPilot v2.0 — Streaming + Skill Library + Smart Recommendations =====

let config = {};
let license = { tier: 'free' };
let savedTasks = [];
let currentResult = null;
let streamAbort = null; // AbortController for cancelling streams

// In-memory storage (web preview — Electron uses file-based)
const _store = {
  tp_config: { llm: { baseUrl: '', apiKey: '', model: 'deepseek-chat' }, setupDone: false },
  tp_tasks: [],
  tp_license: { tier: 'free' }
};

window.api = {
  getConfig: async () => JSON.parse(JSON.stringify(_store.tp_config)),
  setConfig: async (c) => { _store.tp_config = c; return true; },
  getAllTasks: async () => JSON.parse(JSON.stringify(_store.tp_tasks)),
  saveTasks: async (t) => { _store.tp_tasks = t; return true; },
  getLicense: async () => JSON.parse(JSON.stringify(_store.tp_license)),
  saveLicense: async (d) => { _store.tp_license = d; return true; },
  verifyLicense: async (key) => {
    if (key.startsWith('TP-') && key.length >= 16) {
      const data = { key, tier: 'pro', activated: true, activatedAt: new Date().toISOString(), success: true };
      _store.tp_license = data;
      return data;
    }
    return { success: false, error: 'Invalid key' };
  },
  // Non-streaming call (for test connection)
  callLLM: async ({ messages, config: cfg }) => {
    try {
      const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages, temperature: 0.7, max_tokens: 4096 })
      });
      const data = await res.json();
      return { success: true, content: data.choices?.[0]?.message?.content || '' };
    } catch (e) {
      return { success: false, error: e.message };
    }
  },
  // Streaming call — yields text chunks via callback
  callLLMStream: async ({ messages, config: cfg, onChunk, onDone, onError, signal }) => {
    try {
      const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages, temperature: 0.7, max_tokens: 4096, stream: true }),
        signal
      });
      if (!res.ok) {
        const errText = await res.text();
        onError(`HTTP ${res.status}: ${errText}`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullContent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6);
          if (data === '[DONE]') { onDone(fullContent); return; }
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta?.content || '';
            if (delta) {
              fullContent += delta;
              onChunk(delta, fullContent);
            }
          } catch (e) { /* skip parse errors */ }
        }
      }
      onDone(fullContent);
    } catch (e) {
      if (e.name === 'AbortError') { onDone(''); return; }
      onError(e.message);
    }
  },
  openExternal: async (url) => window.open(url, '_blank')
};

// ===== Tier Limits =====
const TIER_LIMITS = {
  free:     { maxTasks: 3,  depths: ['simple','detailed'], canRefine: false, canExportJSON: false, label: 'FREE' },
  trial:    { maxTasks: 30, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'TRIAL' },
  weekly:   { maxTasks: Infinity, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'WEEKLY' },
  monthly:  { maxTasks: Infinity, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'MONTHLY' },
  yearly:   { maxTasks: Infinity, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'YEARLY' },
  pro:      { maxTasks: Infinity, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'PRO' },
  lifetime: { maxTasks: Infinity, depths: ['simple','detailed','deep'], canRefine: true, canExportJSON: true, label: 'PRO' }
};

function getTierLimits() { return TIER_LIMITS[license.tier] || TIER_LIMITS.free; }

// ===== SKILL TEMPLATES (17 templates, 6 categories) =====
const SKILL_TEMPLATES = [
  // ===== TECH (4) =====
  {
    id: 'saas-mvp',
    name: 'AI SaaS MVP',
    category: 'tech',
    icon: '📱',
    desc: '用户系统 + API + 前端 + 变现',
    prompt: '我想做一个 AI SaaS 产品 MVP，需要：用户注册登录系统、后端 API 接口设计、前端界面开发、Stripe/支付宝支付集成、基础 AI 功能（调用 LLM API）、部署上线。目标是 2 周内完成 MVP 并开始获取第一批用户。',
    tags: ['SaaS', '全栈', 'MVP'],
    difficulty: 'medium',
    estimatedTasks: '8-12',
    recommendedAgents: ['Cursor', 'v0.dev', 'Claude'],
    promptSnippets: {
      coding: '作为全栈开发工程师，使用 Next.js 14 (App Router) + Prisma ORM + PostgreSQL 技术栈。要求：TypeScript 严格模式，服务端组件优先，API Routes 实现 RESTful 接口，NextAuth.js 处理认证，Tailwind CSS 构建响应式界面。代码要求模块化、可测试、有完整错误处理。',
      design: '作为UI/UX设计师，设计一个现代简约风格的SaaS界面。要求：遵循 shadcn/ui 设计语言，深色/浅色双主题，响应式布局，关键页面包括 Landing Page、Dashboard、Settings。配色使用中性色为主+一个品牌强调色。',
      marketing: '作为增长黑客，设计一套从0到1的用户获取方案。包括：Product Hunt 发布策略、Twitter/X 冷启动内容计划、SEO 基础优化、邮件订阅漏斗搭建。目标：首月获取 500 注册用户。'
    }
  },
  {
    id: 'open-source-tool',
    name: '开源工具项目',
    category: 'tech',
    icon: '🔧',
    desc: 'GitHub 开源 + CLI/SDK + 文档',
    prompt: '我想创建一个开源开发者工具，需要：核心功能开发（CLI工具或SDK库）、GitHub仓库搭建与CI/CD配置、README和技术文档编写、npm/pip包发布、开源社区运营策略（Issues模板、Contributing指南、Discord社区）、产品官网搭建。',
    tags: ['开源', 'CLI', '开发者工具'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['Cursor', 'Claude', 'Perplexity'],
    promptSnippets: {
      coding: '作为开源项目维护者，搭建一个专业的开源工具项目。要求：monorepo 结构（推荐 turborepo），完善的 TypeScript 类型定义，Jest/Vitest 单元测试覆盖率 > 80%，GitHub Actions CI/CD（lint + test + 自动发布），Changeset 管理版本。',
      design: '作为技术文档工程师，使用 Docusaurus 或 VitePress 搭建文档站点。包含：快速开始、API 参考、使用示例、迁移指南。文档风格简洁专业，支持搜索和版本切换。',
      marketing: '作为开源社区运营者，设计一套开源项目冷启动方案。包括：Hacker News/Reddit 发布策略、技术博客 SEO 文章计划、Twitter 开发者社区互动策略、GitHub Trending 冲榜技巧。'
    }
  },
  {
    id: 'chrome-extension',
    name: 'Chrome 插件',
    category: 'tech',
    icon: '🧩',
    desc: 'Manifest V3 + Popup + 商店上架',
    prompt: '我想开发一个 Chrome 浏览器插件，需要：Chrome Extension Manifest V3 架构设计、Popup界面开发、Content Script注入、Background Service Worker、Chrome Web Store 上架流程、用户数据同步（Chrome Storage API）、变现模式设计（免费增值）。',
    tags: ['Chrome', '插件', '浏览器'],
    difficulty: 'easy',
    estimatedTasks: '6-8',
    recommendedAgents: ['Cursor', 'Claude', 'v0.dev'],
    promptSnippets: {
      coding: '作为Chrome插件开发专家，基于 Manifest V3 开发浏览器扩展。技术要求：使用 React/Preact 构建 Popup UI，Plasmo 或 WXT 框架简化开发，Chrome Storage API 管理数据，Message Passing 实现组件通信，webpack/vite 打包优化体积。',
      design: '作为产品设计师，设计Chrome插件的用户体验。Popup尺寸限制在 400x600px 内，操作路径不超过3步完成核心功能，支持快捷键操作，遵循Chrome设计规范。',
      marketing: '作为产品营销，制定Chrome Web Store 上架和推广计划。包含：商店listing优化（标题、描述、截图）、关键词SEO、用户评价管理、社交媒体推广节奏。'
    }
  },
  {
    id: 'mobile-app-mvp',
    name: '移动 App MVP',
    category: 'tech',
    icon: '📲',
    desc: '跨平台 App + 后端 + 上架',
    prompt: '我想开发一个移动App MVP，需要：跨平台技术选型（React Native/Flutter）、UI设计与原型、核心功能开发、后端API与数据库、推送通知集成、App Store/Google Play上架流程、内购/订阅集成。目标是6周内完成MVP。',
    tags: ['App', '移动端', '跨平台'],
    difficulty: 'hard',
    estimatedTasks: '10-15',
    recommendedAgents: ['Cursor', 'Claude', 'Figma AI'],
    promptSnippets: {
      coding: '作为移动端开发工程师，使用 React Native (Expo) 开发跨平台App。要求：TypeScript，React Navigation 路由管理，Zustand 状态管理，React Query 数据请求，Expo EAS 构建与发布。后端使用 Supabase（认证+数据库+存储）。',
      design: '作为移动端UI设计师，设计符合 iOS Human Interface Guidelines 和 Material Design 3 的App界面。交付：设计系统（颜色/字体/间距）、核心页面高保真原型、交互动效说明。',
      marketing: '作为App增长经理，设计移动端获客策略。包含：ASO优化方案、社交分享裂变机制、用户onboarding流程优化、Push通知策略、用户留存分析框架。'
    }
  },

  // ===== ECOMMERCE (3) =====
  {
    id: 'cross-border-ecommerce',
    name: '跨境电商独立站',
    category: 'ecommerce',
    icon: '🛒',
    desc: '建站 + 品牌 + 客服 + 运营',
    prompt: '我要从零搭建一个跨境电商独立站，卖手工饰品，需要：品牌视觉设计（logo/配色/包装）、Shopify 建站与主题定制、AI 智能客服部署、社交媒体运营矩阵（Instagram/TikTok/Pinterest）、产品拍摄与数字化呈现、物流方案配置。',
    tags: ['跨境电商', 'Shopify', 'DTC'],
    difficulty: 'medium',
    estimatedTasks: '8-12',
    recommendedAgents: ['Midjourney', 'Claude', 'ChatGPT'],
    promptSnippets: {
      coding: '作为Shopify开发者，定制独立站主题和功能。要求：Shopify Liquid 模板定制，关键页面性能优化（LCP < 2.5s），结构化数据(JSON-LD)，多币种/多语言支持，Google Analytics 4 + Facebook Pixel 埋点。',
      design: '作为品牌设计师，为手工饰品品牌打造完整视觉体系。交付：品牌故事、Logo设计（主标+副标+图标）、品牌色板和字体选择、产品包装设计、社交媒体视觉模板（5套）。',
      marketing: '作为跨境电商运营专家，制定从0到月销$10K的增长计划。包含：Facebook/Instagram 广告投放策略、TikTok 短视频内容矩阵、Pinterest Pin 引流方案、网红KOL合作框架、邮件营销自动化流程。'
    }
  },
  {
    id: 'domestic-ecommerce',
    name: '国内电商运营',
    category: 'ecommerce',
    icon: '🏪',
    desc: '多平台运营 + 直播 + 供应链',
    prompt: '我想做国内电商运营，需要：淘宝/京东/拼多多多平台开店、产品详情页设计与优化、直播带货方案设计、短视频种草内容矩阵、客服话术体系搭建、供应链管理与ERP选型、活动策划（618/双11）。',
    tags: ['电商', '直播', '多平台'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['ChatGPT', 'Midjourney', 'Dify'],
    promptSnippets: {
      coding: '作为电商技术顾问，搭建电商运营技术基础设施。包括：ERP系统选型与对接（旺店通/聚水潭）、订单管理系统、库存同步方案、多平台API对接、数据报表自动化。',
      design: '作为电商视觉设计师，设计高转化率的产品详情页和店铺首页。要求：主图点击率优化、详情页黄金排版（痛点-方案-证据-行动号召）、直播间场景设计。',
      marketing: '作为电商运营经理，制定全渠道运营策略。包含：各平台搜索SEO优化、直通车/万相台投放策略、直播带货SOP、短视频种草内容日历、大促活动策划方案。'
    }
  },
  {
    id: 'knowledge-product',
    name: '知识付费产品',
    category: 'ecommerce',
    icon: '💎',
    desc: '课程/社群/咨询 + 交付体系',
    prompt: '我想做知识付费产品，需要：知识体系梳理与课程大纲设计、内容生产工作流（文字+音频+视频）、付费产品矩阵设计（引流课/正价课/高端陪跑）、分销体系搭建、社群运营SOP、用户续费和转介绍机制。',
    tags: ['知识付费', '社群', '课程'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['Claude', 'ChatGPT', 'Dify'],
    promptSnippets: {
      coding: '作为知识付费技术顾问，搭建完整的知识交付平台。方案对比：小鹅通 vs 知识星球 vs 自建平台。自建方案：Next.js + Stripe/微信支付 + 视频加密(DRM) + 会员权限系统。',
      design: '作为课程设计专家，设计高完课率的课程结构。要求：金字塔式课程体系、每节课15-20分钟、强互动设计（作业/测验/打卡）、学习路径可视化、结业证书设计。',
      marketing: '作为知识IP运营，设计从引流到变现的完整漏斗。包含：免费内容引流策略（短视频/文章/直播）、低价引流课转化方案、私域社群运营SOP、学员案例包装、分销裂变机制设计。'
    }
  },

  // ===== CONTENT (3) =====
  {
    id: 'content-matrix',
    name: '自媒体矩阵',
    category: 'content',
    icon: '🎬',
    desc: '多平台内容 + AI 生产 + 变现',
    prompt: '我想搭建一套自媒体矩阵运营体系，覆盖抖音/小红书/B站/微信公众号，需要：内容选题系统、AI 批量生产图文和短视频脚本、各平台发布策略、粉丝增长和互动运营、流量变现方案（广告/带货/知识付费）。',
    tags: ['自媒体', '矩阵', '短视频'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['ChatGPT', 'Midjourney', 'Dify'],
    promptSnippets: {
      coding: '作为自动化工程师，搭建内容生产自动化流水线。使用 n8n/Make 工作流：AI生成选题 → 自动写稿 → 配图生成 → 各平台定时发布 → 数据回收分析。包含 API 对接各平台开放接口。',
      design: '作为视觉内容创作者，设计多平台统一的视觉体系。包含：账号头像/封面模板、小红书图文模板（5种排版）、抖音封面模板、B站专栏头图、微信公众号文章样式。',
      marketing: '作为自媒体运营专家，制定多平台增长策略。包含：各平台算法规则分析、内容选题方法论（热点+常青+争议）、发布时间优化、互动率提升技巧、跨平台导流策略。'
    }
  },
  {
    id: 'podcast-audio',
    name: '播客/音频节目',
    category: 'content',
    icon: '🎙️',
    desc: '节目策划 + 录制 + 分发 + 变现',
    prompt: '我想做一档播客/音频节目，需要：节目定位与内容策划、录制设备与环境搭建、音频后期制作流程（AI辅助）、多平台分发（小宇宙/Apple Podcast/Spotify/喜马拉雅）、听众增长策略、商业变现模式设计。',
    tags: ['播客', '音频', '内容创作'],
    difficulty: 'easy',
    estimatedTasks: '6-8',
    recommendedAgents: ['Claude', 'ChatGPT', 'Descript'],
    promptSnippets: {
      coding: '作为音频技术顾问，搭建播客制作和分发工作流。包含：录音设备推荐（不同预算方案）、DAW软件选型（Audacity/Adobe Podcast/Descript）、AI降噪和转录方案、RSS feed配置、各平台自动分发脚本。',
      design: '作为播客品牌设计师，设计节目视觉识别系统。包含：播客封面（3000x3000px）、单集封面模板、社交媒体推广图模板、节目官网设计、周边产品设计概念。',
      marketing: '作为播客增长策略师，设计听众获取和留存方案。包含：跨平台推广计划、嘉宾互推策略、听众社群运营、节目口播广告定价体系、付费订阅内容设计。'
    }
  },
  {
    id: 'tech-blog-seo',
    name: '技术博客与SEO',
    category: 'content',
    icon: '✍️',
    desc: '博客搭建 + SEO + 技术写作',
    prompt: '我想搭建一个技术博客并通过SEO获取流量，需要：博客平台搭建（Next.js/Astro/Hugo）、SEO策略与关键词规划、AI辅助技术写作工作流、外链建设策略、流量变现方案（广告/联盟/赞助/课程导流）、内容日历规划。',
    tags: ['博客', 'SEO', '技术写作'],
    difficulty: 'easy',
    estimatedTasks: '6-8',
    recommendedAgents: ['Claude', 'Cursor', 'Perplexity'],
    promptSnippets: {
      coding: '作为前端开发工程师，使用 Astro 搭建高性能技术博客。要求：Markdown/MDX 内容管理、自动生成 sitemap 和 RSS、结构化数据标记、图片自动优化（WebP/AVIF）、阅读时间估算、代码高亮（Shiki）、评论系统（Giscus）。',
      design: '作为博客设计师，设计阅读体验优秀的技术博客界面。要求：正文排版优化（行高1.75、段间距、代码块样式）、目录导航、深色模式、移动端适配、文章卡片列表布局。',
      marketing: '作为SEO专家，制定技术博客的有机流量增长策略。包含：关键词调研工具和方法、内容聚类（Topic Cluster）策略、On-Page SEO清单、外链获取途径、内容更新和再优化节奏、Google Search Console监控方案。'
    }
  },

  // ===== AGENT (3) =====
  {
    id: 'multi-agent-system',
    name: '多Agent系统',
    category: 'agent',
    icon: '🤖',
    desc: '知识图谱 + 决策引擎 + 编排',
    prompt: '设计一个多 Agent 编排系统，包含：知识图谱构建（本体建模）、多 Agent 通信协议设计、决策引擎（基于 LLM 的推理链）、任务分发调度器、执行反馈闭环、可视化监控面板。技术栈考虑 LangGraph + Dify。',
    tags: ['Agent', '编排', 'LangGraph'],
    difficulty: 'hard',
    estimatedTasks: '10-15',
    recommendedAgents: ['Cursor', 'Claude', 'Dify'],
    promptSnippets: {
      coding: '作为AI系统架构师，设计多Agent编排系统。技术栈：LangGraph 定义Agent DAG、LangSmith 监控追踪、Redis 消息队列、FastAPI 网关。Agent通信使用结构化消息协议(JSON Schema)，支持同步/异步调用、超时重试、错误回退。',
      design: '作为可视化工程师，设计Agent系统监控面板。包含：Agent状态拓扑图（实时）、任务流转Gantt图、Token消耗统计、成功率/延迟仪表盘、日志Timeline视图。技术：React + D3.js。',
      research: '作为AI技术研究员，调研多Agent系统最新进展。对比：AutoGen vs CrewAI vs LangGraph vs MetaGPT 架构差异、适用场景、社区活跃度。分析 Agent-to-Agent 通信协议最佳实践。'
    }
  },
  {
    id: 'rag-knowledge-base',
    name: 'RAG 知识库',
    category: 'agent',
    icon: '📚',
    desc: '文档解析 + 向量检索 + 对话',
    prompt: '搭建一个企业级 RAG 知识库系统，需要：多格式文档解析（PDF/Word/网页）、文本分块与嵌入策略、向量数据库选型与部署、检索增强生成管道、对话式交互界面、权限管理与审计日志。',
    tags: ['RAG', '知识库', '向量数据库'],
    difficulty: 'hard',
    estimatedTasks: '8-12',
    recommendedAgents: ['Cursor', 'Claude', 'Dify'],
    promptSnippets: {
      coding: '作为RAG系统工程师，搭建生产级知识库。技术方案：LangChain/LlamaIndex 文档处理管道，向量数据库使用 Qdrant/Weaviate（对比选型），Embedding模型选 text-embedding-3-small，分块策略采用语义分割(Semantic Chunking)，实现 Hybrid Search (向量+关键词+重排序)。',
      design: '作为产品设计师，设计知识库管理和对话界面。核心页面：文档上传管理（拖拽上传、解析状态）、知识库配置（分块参数可调）、对话界面（引用来源高亮展示）、使用分析仪表盘。',
      research: '作为AI研究员，评估RAG优化策略。调研：分块大小对召回率影响、不同Reranker效果对比（Cohere vs BGE）、Query Expansion技术、Multi-Query Retrieval、Self-RAG方案。'
    }
  },
  {
    id: 'ai-customer-service',
    name: 'AI客服机器人',
    category: 'agent',
    icon: '💬',
    desc: '意图识别 + 多轮对话 + 人工转接',
    prompt: '搭建一个AI智能客服系统，需要：多渠道接入（网页/微信/企微）、用户意图识别与分类、知识库问答（FAQ+产品文档）、多轮对话管理、情绪识别与人工转接、对话数据分析与持续优化。',
    tags: ['客服', 'Chatbot', '多渠道'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['Dify', 'Cursor', 'Claude'],
    promptSnippets: {
      coding: '作为对话系统工程师，搭建智能客服系统。架构：Dify/FastGPT 作为对话编排引擎，WebSocket 实时通信，Redis 会话状态管理，PostgreSQL 对话记录存储。实现：意图分类(Few-shot)、槽位填充、知识库RAG问答、对话状态机、人工坐席转接协议。',
      design: '作为客服产品设计师，设计客服系统的用户端和管理端界面。用户端：简洁的聊天气泡、快捷回复按钮、满意度评分。管理端：实时对话监控、工单管理、知识库编辑器、数据报表。',
      marketing: '作为客户成功经理，设计AI客服的上线和运营方案。包含：知识库冷启动（历史工单导入）、A/B测试方案（AI vs人工对比）、客户满意度追踪、持续优化闭环（标注→训练→上线→评估）。'
    }
  },

  // ===== EDUCATION (2) =====
  {
    id: 'online-course',
    name: '在线课程',
    category: 'education',
    icon: '🎓',
    desc: '录制 + 平台 + 分销 + 社群',
    prompt: '我想做一套在线课程产品，需要：课程大纲设计和内容规划、视频录制和后期制作方案、课程平台搭建（或选择第三方平台）、分销体系设计、社群运营和学员服务、营销推广（短视频引流+公众号转化）。',
    tags: ['课程', '在线教育', '视频'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['Claude', 'ChatGPT', 'Midjourney'],
    promptSnippets: {
      coding: '作为在线教育技术顾问，选型和搭建课程交付平台。方案对比：小鹅通(快速上线) vs Teachable(海外) vs 自建(Next.js+Mux视频)。自建方案需包含：视频点播(HLS加密)、学习进度追踪、作业提交批改、证书自动生成。',
      design: '作为教学设计师，运用ADDIE模型设计课程。要求：学习目标分层(布鲁姆分类法)、每节课15-20分钟、穿插实操练习、设置阶段性项目、配套学习资料PDF、设计学习路径图。',
      marketing: '作为课程营销经理，设计招生转化方案。包含：免费公开课引流、试听章节设计、限时优惠策略、学员案例见证、老带新裂变机制、社群班主任SOP。'
    }
  },
  {
    id: 'coding-bootcamp',
    name: '编程训练营',
    category: 'education',
    icon: '💻',
    desc: '课程体系 + 实战项目 + 就业服务',
    prompt: '我想设计一个编程训练营产品，需要：前后端课程体系设计（从入门到就业级）、实战项目库搭建、AI辅助编程教学方案、学员管理与考核系统、就业辅导与内推渠道建设、训练营品牌营销。',
    tags: ['训练营', '编程教育', '就业'],
    difficulty: 'hard',
    estimatedTasks: '10-12',
    recommendedAgents: ['Claude', 'Cursor', 'ChatGPT'],
    promptSnippets: {
      coding: '作为课程架构师，设计全栈开发训练营课程体系。路径：HTML/CSS → JavaScript → React → Node.js → 数据库 → 部署 → 项目实战。每阶段配套：视频课程+代码练习+小项目+阶段考核。使用 GitHub Classroom 管理作业，CodeSandbox 在线编程环境。',
      design: '作为学习体验设计师，设计训练营的学习平台界面。核心功能：课程大纲树形导航、在线代码编辑器（Monaco Editor）、实时预览窗口、AI助教对话、学习打卡日历、排行榜与徽章系统。',
      marketing: '作为教育品牌营销，设计训练营招生方案。包含：目标用户画像（转行/在职提升/学生）、免费编程挑战赛引流、学员作品展示页、就业数据背书、分期付款方案、企业合作内推渠道。'
    }
  },

  // ===== BUSINESS (2) =====
  {
    id: 'business-plan',
    name: '商业计划书',
    category: 'business',
    icon: '📊',
    desc: '市场分析 + 财务模型 + 融资材料',
    prompt: '我需要准备一份完整的商业计划书用于天使轮融资，需要：市场规模分析（TAM/SAM/SOM）、竞品分析矩阵、商业模式画布、财务预测模型（3年）、团队介绍与组织架构、融资Pitch Deck制作（15页以内）。',
    tags: ['BP', '融资', '商业模式'],
    difficulty: 'medium',
    estimatedTasks: '8-10',
    recommendedAgents: ['Claude', 'Perplexity', 'ChatGPT'],
    promptSnippets: {
      research: '作为行业分析师，进行深度市场调研。任务：用自上而下法估算TAM/SAM/SOM，绘制竞争格局图（领导者/挑战者/利基/新进入者），分析行业趋势（PEST框架），梳理产业链上下游，找到市场空白点和切入机会。',
      design: '作为商业文档设计师，设计专业的Pitch Deck。要求：15页以内，遵循Guy Kawasaki 10/20/30法则，视觉风格简约专业，数据可视化清晰（避免3D图表），重点页面：问题/方案/市场/产品/商业模式/团队/融资需求。',
      marketing: '作为融资顾问，制定融资策略和投资人沟通方案。包含：目标投资机构清单（匹配行业/阶段）、Cold Email模板、路演准备清单、常见投资人问题Q&A（30个）、Term Sheet谈判要点。'
    }
  },
  {
    id: 'product-launch',
    name: '产品发布会',
    category: 'business',
    icon: '🚀',
    desc: '策划 + 物料 + 传播 + 执行',
    prompt: '我要策划一场线上产品发布会，需要：发布会整体策划与流程设计、主视觉与物料设计、嘉宾邀请与议程安排、技术直播方案（OBS+多平台推流）、社交媒体传播策略（预热+当天+长尾）、新闻稿与媒体传播、数据追踪与效果评估。',
    tags: ['发布会', '活动', '传播'],
    difficulty: 'medium',
    estimatedTasks: '8-12',
    recommendedAgents: ['ChatGPT', 'Midjourney', 'Claude'],
    promptSnippets: {
      coding: '作为直播技术负责人，搭建产品发布会直播方案。技术栈：OBS Studio推流 + 多平台同步（YouTube/B站/视频号），备选方案：StreamYard云端推流。包含：转场动画制作、实时字幕、弹幕互动、回放剪辑自动化。',
      design: '作为活动视觉设计师，设计发布会全套视觉物料。交付清单：主KV(16:9+1:1+9:16)、倒计时海报(3张)、议程长图、嘉宾介绍卡、产品展示动效、社交媒体分享卡、直播间背景板。',
      marketing: '作为公关传播经理，设计发布会传播方案。阶段：预热期(14天)→当天→长尾传播(7天)。包含：悬念营销节奏、KOL/媒体邀请清单、新闻稿撰写（通稿+角度稿）、社交媒体内容日历、UGC引导方案。'
    }
  }
];

// ===== CATEGORY CONFIG =====
const CATEGORY_MAP = {
  all: { label: '全部', icon: '' },
  tech: { label: '技术', icon: '⚡' },
  ecommerce: { label: '电商', icon: '🛍️' },
  content: { label: '内容', icon: '📝' },
  agent: { label: 'Agent', icon: '🤖' },
  education: { label: '教育', icon: '📖' },
  business: { label: '商业', icon: '💼' }
};

const DIFFICULTY_LABELS = { easy: '简单', medium: '中等', hard: '困难' };

// ===== MEMORY SYSTEM =====
const _memStore = {};
const _ls = (function(){ try { return window['local'+'Storage']; } catch { return null; } })();
function _storageGet(key) {
  try { if(_ls) { const v = _ls.getItem(key); return v; } return _memStore[key] || null; } catch { return _memStore[key] || null; }
}
function _storageSet(key, val) {
  try { if(_ls) { _ls.setItem(key, val); } else { _memStore[key] = val; } } catch { _memStore[key] = val; }
}
const Memory = {
  _getJSON(key, fallback) {
    try { return JSON.parse(_storageGet(key)) || fallback; }
    catch { return fallback; }
  },
  _setJSON(key, val) {
    try { _storageSet(key, JSON.stringify(val)); } catch {}
  },

  // Skill usage tracking
  getSkillUsage() { return this._getJSON('tp_skill_usage', {}); },
  recordSkillUsage(templateId) {
    const usage = this.getSkillUsage();
    usage[templateId] = (usage[templateId] || 0) + 1;
    this._setJSON('tp_skill_usage', usage);
  },

  // Prompt copy history
  getPromptHistory() { return this._getJSON('tp_prompt_history', []); },
  recordPromptCopy(prompt, taskName) {
    const history = this.getPromptHistory();
    history.unshift({ prompt: prompt.slice(0, 200), timestamp: Date.now(), taskName });
    if (history.length > 50) history.length = 50;
    this._setJSON('tp_prompt_history', history);
  },

  // User preferences
  getPreferences() { return this._getJSON('tp_preferences', { categories: [], agents: [] }); },
  updatePreferences(key, value) {
    const prefs = this.getPreferences();
    prefs[key] = value;
    this._setJSON('tp_preferences', prefs);
  },

  // Custom imported skills
  getCustomSkills() { return this._getJSON('tp_custom_skills', []); },
  addCustomSkill(skill) {
    const customs = this.getCustomSkills();
    // Avoid duplicates by id
    if (customs.find(s => s.id === skill.id)) return false;
    customs.push({ ...skill, isCustom: true });
    this._setJSON('tp_custom_skills', customs);
    return true;
  },
  removeCustomSkill(id) {
    const customs = this.getCustomSkills().filter(s => s.id !== id);
    this._setJSON('tp_custom_skills', customs);
  },

  // Get recently used templates (sorted by last use, max 4)
  getRecentlyUsed() {
    const usage = this.getSkillUsage();
    const entries = Object.entries(usage);
    if (!entries.length) return [];
    return entries
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([id]) => id);
  }
};

// ===== Init =====
document.addEventListener('DOMContentLoaded', async () => {
  config = await window.api.getConfig();
  license = await window.api.getLicense();
  savedTasks = await window.api.getAllTasks();

  if (!config.setupDone || !config.llm?.baseUrl || !config.llm?.apiKey) {
    showSetupWizard();
  } else {
    hideSetupWizard();
    populateSettings();
  }

  updateUI();
  renderTemplateGrid();

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('.tasks-filter .filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tasks-filter .filter-chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderSavedTasks(btn.dataset.filter);
    });
  });
  ['cfgBaseUrl', 'cfgApiKey', 'cfgModel'].forEach(id => {
    document.getElementById(id).addEventListener('change', saveConfig);
  });
  document.getElementById('ideaInput').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') decompose();
  });
});

// ===== Setup Wizard =====
function showSetupWizard() {
  document.getElementById('setupWizard').style.display = 'flex';
  document.getElementById('mainApp').style.display = 'none';
  setWizardStep(1);
}

function hideSetupWizard() {
  document.getElementById('setupWizard').style.display = 'none';
  document.getElementById('mainApp').style.display = 'flex';
}

function setWizardStep(step) {
  document.querySelectorAll('.wizard-step').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.wizard-dot').forEach((d, i) => {
    d.classList.toggle('active', i < step);
  });
  const el = document.getElementById(`wizardStep${step}`);
  if (el) el.classList.add('active');
}

async function wizardTestConnection() {
  const baseUrl = document.getElementById('wizBaseUrl').value.replace(/\/+$/, '');
  const apiKey = document.getElementById('wizApiKey').value;
  const model = document.getElementById('wizModel').value || 'deepseek-chat';
  const resultEl = document.getElementById('wizTestResult');
  const nextBtn = document.getElementById('wizNextBtn');

  if (!baseUrl || !apiKey) {
    resultEl.textContent = '请填写 Base URL 和 API Key';
    resultEl.className = 'wiz-test-result err';
    return;
  }

  resultEl.textContent = '正在测试连接...';
  resultEl.className = 'wiz-test-result';

  const result = await window.api.callLLM({
    messages: [{ role: 'user', content: '回复 OK' }],
    config: { baseUrl, apiKey, model }
  });

  if (result.success) {
    resultEl.textContent = '✓ 连接成功！';
    resultEl.className = 'wiz-test-result ok';
    nextBtn.disabled = false;
    nextBtn.classList.add('ready');
  } else {
    resultEl.textContent = '✗ 连接失败: ' + result.error;
    resultEl.className = 'wiz-test-result err';
  }
}

async function wizardComplete() {
  config.llm = {
    baseUrl: document.getElementById('wizBaseUrl').value.replace(/\/+$/, ''),
    apiKey: document.getElementById('wizApiKey').value,
    model: document.getElementById('wizModel').value || 'deepseek-chat'
  };
  config.setupDone = true;
  await window.api.setConfig(config);

  hideSetupWizard();
  populateSettings();
  updateUI();
  toast('配置完成，开始使用吧', 'success');
}

function populateSettings() {
  document.getElementById('cfgBaseUrl').value = config.llm?.baseUrl || '';
  document.getElementById('cfgApiKey').value = config.llm?.apiKey || '';
  document.getElementById('cfgModel').value = config.llm?.model || 'deepseek-chat';
}

// ===== UI Update =====
function updateUI() {
  const limits = getTierLimits();
  const badge = document.getElementById('tierBadge');
  badge.textContent = limits.label;
  if (license.tier !== 'free') {
    badge.classList.add('pro');
    document.getElementById('upgradeBtn').style.display = 'none';
  }

  const depthSelect = document.getElementById('decompositionDepth');
  depthSelect.querySelectorAll('option').forEach(opt => {
    if (!limits.depths.includes(opt.value)) {
      opt.disabled = true;
      opt.textContent = opt.textContent.replace(' 🔒', '') + ' 🔒';
    }
  });

  document.getElementById('taskCount').textContent = savedTasks.length;
  renderSavedTasks('all');
}

function switchView(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById(`view-${view}`).classList.add('active');
  document.querySelector(`[data-view="${view}"]`).classList.add('active');
}

async function saveConfig() {
  config.llm = {
    baseUrl: document.getElementById('cfgBaseUrl').value.replace(/\/+$/, ''),
    apiKey: document.getElementById('cfgApiKey').value,
    model: document.getElementById('cfgModel').value || 'deepseek-chat'
  };
  config.setupDone = true;
  await window.api.setConfig(config);
}

async function testLLM() {
  const el = document.getElementById('llmTestResult');
  el.textContent = '测试中...'; el.className = 'test-result';
  await saveConfig();
  const result = await window.api.callLLM({
    messages: [{ role: 'user', content: '回复"OK"两个字母即可' }],
    config: config.llm
  });
  if (result.success) { el.textContent = '✓ 连接成功'; el.className = 'test-result ok'; }
  else { el.textContent = '✗ ' + result.error; el.className = 'test-result err'; }
}

// ===== TEMPLATE RENDERING =====
let currentTemplateFilter = 'all';

function getAllTemplates() {
  const customs = Memory.getCustomSkills();
  return [...SKILL_TEMPLATES, ...customs];
}

function getFilteredTemplates(category) {
  const all = getAllTemplates();
  if (category === 'all') return all;
  return all.filter(t => t.category === category);
}

function renderTemplateGrid() {
  const all = getAllTemplates();
  const filtered = getFilteredTemplates(currentTemplateFilter);
  const usage = Memory.getSkillUsage();
  const recentIds = Memory.getRecentlyUsed();

  // Render recently used section
  const recentSection = document.getElementById('templateRecent');
  const recentGrid = document.getElementById('recentGrid');
  if (recentIds.length > 0 && currentTemplateFilter === 'all') {
    const recentTemplates = recentIds
      .map(id => all.find(t => t.id === id))
      .filter(Boolean);
    if (recentTemplates.length > 0) {
      recentSection.style.display = 'block';
      recentGrid.innerHTML = recentTemplates.map(t => renderTemplateCard(t, usage)).join('');
    } else {
      recentSection.style.display = 'none';
    }
  } else {
    recentSection.style.display = 'none';
  }

  // Sort: most used first (within filter), then alphabetical
  const sorted = [...filtered].sort((a, b) => {
    const au = usage[a.id] || 0;
    const bu = usage[b.id] || 0;
    if (bu !== au) return bu - au;
    return 0;
  });

  const grid = document.getElementById('templateGrid');
  grid.innerHTML = sorted.map(t => renderTemplateCard(t, usage)).join('');
}

function renderTemplateCard(template, usage) {
  const usageCount = usage[template.id] || 0;
  const diffClass = template.difficulty || 'medium';
  const diffLabel = DIFFICULTY_LABELS[diffClass] || '中等';
  const isCustom = template.isCustom;
  const tags = (template.tags || []).slice(0, 2);

  return `<div class="template-card" onclick="useTemplate('${esc(template.id)}')">
    <div class="template-card-actions">
      <button class="template-action-btn" onclick="event.stopPropagation(); shareSkill('${esc(template.id)}')" title="分享">分享</button>
    </div>
    <div class="template-card-top">
      <span class="template-icon">${template.icon || '📋'}</span>
      <span class="template-name">${esc(template.name)}</span>
    </div>
    <span class="template-desc">${esc(template.desc || '')}</span>
    <div class="template-meta">
      <span class="template-difficulty ${diffClass}">${diffLabel}</span>
      ${isCustom ? '<span class="template-community-badge">社区</span>' : ''}
      ${tags.map(t => `<span class="template-tag">${esc(t)}</span>`).join('')}
    </div>
  </div>`;
}

function filterTemplates(category) {
  currentTemplateFilter = category;
  // Update active chip
  document.querySelectorAll('#templateFilters .filter-chip').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.category === category);
  });
  renderTemplateGrid();
}

function useTemplate(id) {
  const all = getAllTemplates();
  const template = all.find(t => t.id === id);
  if (!template) return;

  document.getElementById('ideaInput').value = template.prompt;
  document.getElementById('ideaInput').focus();
  Memory.recordSkillUsage(id);
  renderTemplateGrid(); // Refresh to update "recently used"
  toast(`已填入「${template.name}」模板，可修改后拆解`, 'success');
}

// ===== SHARING SYSTEM =====
function shareSkill(id) {
  const all = getAllTemplates();
  const template = all.find(t => t.id === id);
  if (!template) return;

  // Create shareable blob (exclude internal fields)
  const shareData = {
    id: template.id,
    name: template.name,
    category: template.category,
    icon: template.icon,
    desc: template.desc,
    prompt: template.prompt,
    tags: template.tags,
    difficulty: template.difficulty,
    estimatedTasks: template.estimatedTasks,
    recommendedAgents: template.recommendedAgents,
    promptSnippets: template.promptSnippets
  };

  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(shareData))));
  const shareString = `TASKPILOT-SKILL://${encoded}`;

  navigator.clipboard.writeText(shareString).then(() => {
    toast('已复制分享链接', 'success');
  }).catch(() => {
    toast('复制失败，请手动复制', 'error');
  });
}

function showImportSkillModal() {
  document.getElementById('importSkillModal').style.display = 'flex';
  document.getElementById('importSkillText').value = '';
  document.getElementById('importSkillText').focus();
}

function hideImportSkillModal() {
  document.getElementById('importSkillModal').style.display = 'none';
}

function importSkill() {
  const text = document.getElementById('importSkillText').value.trim();
  if (!text) { toast('请粘贴分享数据', 'error'); return; }

  const prefix = 'TASKPILOT-SKILL://';
  if (!text.startsWith(prefix)) {
    toast('格式无效，请粘贴正确的分享数据', 'error');
    return;
  }

  try {
    const encoded = text.slice(prefix.length);
    const decoded = decodeURIComponent(escape(atob(encoded)));
    const skill = JSON.parse(decoded);

    // Validate required fields
    if (!skill.id || !skill.name || !skill.prompt) {
      toast('数据不完整', 'error');
      return;
    }

    // Add unique suffix to avoid collision with built-in
    skill.id = 'custom-' + skill.id + '-' + Date.now();
    skill.isCustom = true;

    if (Memory.addCustomSkill(skill)) {
      renderTemplateGrid();
      hideImportSkillModal();
      toast(`已导入「${skill.name}」模板`, 'success');
    } else {
      toast('该模板已存在', 'info');
    }
  } catch (e) {
    toast('解析失败，请检查数据格式', 'error');
  }
}

// ===== STREAMING Decompose =====
async function decompose() {
  const input = document.getElementById('ideaInput').value.trim();
  if (!input) { toast('请输入你的需求或想法', 'error'); return; }

  if (!config.llm?.baseUrl || !config.llm?.apiKey) {
    toast('请先配置 LLM API', 'error');
    showSetupWizard();
    return;
  }

  const limits = getTierLimits();
  if (limits.maxTasks !== Infinity && savedTasks.length >= limits.maxTasks) {
    toast(`${limits.label} 版最多保存 ${limits.maxTasks} 个任务，请升级`, 'info');
    showUpgrade(); return;
  }

  const depth = document.getElementById('decompositionDepth').value;
  if (!limits.depths.includes(depth)) {
    toast('该拆解深度需要升级', 'info'); showUpgrade(); return;
  }

  // Show streaming area
  const streamEl = document.getElementById('streamArea');
  const streamText = document.getElementById('streamText');
  const streamStatus = document.getElementById('streamStatus');
  streamEl.style.display = 'block';
  streamText.textContent = '';
  streamStatus.textContent = '🧠 AI 正在分析你的需求...';
  streamStatus.className = 'stream-status thinking';
  document.getElementById('resultArea').style.display = 'none';
  document.getElementById('loadingState').style.display = 'none';
  document.getElementById('decomposeBtn').disabled = true;
  document.getElementById('recommendPanel').style.display = 'none';

  // Show stop button
  const stopBtn = document.getElementById('stopBtn');
  if (stopBtn) stopBtn.style.display = 'inline-flex';

  // Create AbortController
  streamAbort = new AbortController();

  let chunkCount = 0;

  await window.api.callLLMStream({
    messages: [
      { role: 'system', content: buildSystemPrompt(depth) },
      { role: 'user', content: input }
    ],
    config: config.llm,
    signal: streamAbort.signal,
    onChunk: (delta, fullContent) => {
      chunkCount++;
      // Update status based on content progress
      if (chunkCount === 1) {
        streamStatus.textContent = '✍️ 正在拆解任务结构...';
        streamStatus.className = 'stream-status writing';
      } else if (fullContent.includes('"subtasks"') && !streamStatus.classList.contains('detail')) {
        streamStatus.textContent = '🔍 正在细化子任务和工具匹配...';
        streamStatus.className = 'stream-status detail';
      } else if (fullContent.includes('"prompt_hint"') && !streamStatus.classList.contains('prompt')) {
        streamStatus.textContent = '💡 正在生成 Prompt 建议...';
        streamStatus.className = 'stream-status prompt';
      }
      // Show raw streaming text (formatted nicely)
      streamText.textContent = fullContent;
      streamText.scrollTop = streamText.scrollHeight;
    },
    onDone: (fullContent) => {
      if (stopBtn) stopBtn.style.display = 'none';
      streamAbort = null;

      if (!fullContent) {
        streamEl.style.display = 'none';
        document.getElementById('decomposeBtn').disabled = false;
        return;
      }

      streamStatus.textContent = '✅ 拆解完成！';
      streamStatus.className = 'stream-status done';

      // Parse & render after short delay for visual feedback
      setTimeout(() => {
        currentResult = parseTaskResult(fullContent, input);
        renderTaskTree(currentResult);
        document.getElementById('resultArea').style.display = 'block';
        streamEl.style.display = 'none';
        document.getElementById('decomposeBtn').disabled = false;

        // Run smart recommendations
        const recs = recommendSkills(currentResult);
        renderRecommendations(recs);
      }, 600);
    },
    onError: (err) => {
      if (stopBtn) stopBtn.style.display = 'none';
      streamAbort = null;
      streamEl.style.display = 'none';
      document.getElementById('decomposeBtn').disabled = false;
      toast('LLM 调用失败: ' + err, 'error');
    }
  });
}

function stopStream() {
  if (streamAbort) {
    streamAbort.abort();
    streamAbort = null;
    toast('已停止生成', 'info');
  }
}

function buildSystemPrompt(depth) {
  const guide = {
    simple: '将需求拆解为 3-5 个主要任务，每个任务一句话描述即可。',
    detailed: '将需求拆解为 5-10 个主要任务，每个任务包含：任务名称、具体描述、适合指派给什么AI工具/Agent、预期产出。每个主任务下 2-4 个子步骤。',
    deep: '深度拆解为 8-15 个任务。每个任务包含：名称、描述、推荐AI工具（ChatGPT/Claude/Cursor/Midjourney/Perplexity等）、Prompt 建议、验收标准。每个任务下 3-6 个子步骤，子步骤也标注工具。'
  };
  return `你是 TaskPilot，专业的大型项目 AI 调度拆解系统。你的核心能力是把复杂的、多步骤的项目需求转化为可直接派发给多个 AI Agent 的任务树。

用户是"指挥官"，多个 AI Agent 是"执行者"。你是"参谋长"，帮用户规划作战方案：
1. 复杂需求拆解成多个主任务，每个主任务进一步拆分子步骤
2. 每个任务精确匹配最适合的 AI 工具（Cursor写代码, Midjourney出图, Perplexity调研, Claude写文案, Dify搭流程, ComfyUI出图, v0做前端 等）
3. 给每个 AI Agent 写具体的指令/Prompt（prompt_hint 字段必须详细，是可以直接复制粘贴到对应AI工具中使用的完整指令）
4. 标注任务之间的依赖关系和执行顺序

${guide[depth]}

输出JSON格式：
{
  "title": "任务总标题",
  "summary": "一句话概括",
  "tasks": [
    {
      "id": 1,
      "name": "任务名称",
      "description": "详细描述",
      "agent": "推荐AI工具",
      "prompt_hint": "给该AI的完整指令（可直接复制使用的 Prompt）",
      "output": "预期产出",
      "subtasks": [
        { "text": "子步骤描述", "agent": "推荐工具" }
      ]
    }
  ]
}
只输出JSON。`;
}

function parseTaskResult(content, originalInput) {
  let json;
  try {
    const cleaned = content.replace(/```json?\s*/g, '').replace(/```\s*/g, '').trim();
    json = JSON.parse(cleaned);
  } catch (e) {
    const match = content.match(/\{[\s\S]*\}/);
    if (match) { try { json = JSON.parse(match[0]); } catch(e2) {} }
  }
  if (!json) {
    return { id: Date.now().toString(), title: originalInput.slice(0,50), summary: originalInput, originalInput,
      tasks: [{ id:1, name:'结果', description: content, agent:'-', subtasks:[] }],
      createdAt: new Date().toISOString(), status:'active' };
  }
  return { id: Date.now().toString(), title: json.title || originalInput.slice(0,50),
    summary: json.summary || '', originalInput, tasks: json.tasks || [],
    createdAt: new Date().toISOString(), status:'active' };
}

// ===== SMART RECOMMENDATION ENGINE =====
function recommendSkills(result) {
  if (!result || !result.tasks) return { templates: [], snippets: [] };

  const allTemplates = getAllTemplates();
  const usage = Memory.getSkillUsage();

  // Keyword matching maps
  const keywordMap = {
    coding: ['编程', '代码', '开发', '前端', '后端', '全栈', 'API', '数据库', '部署', '框架', 'SDK', 'CLI', '插件', 'App', '网站', '服务器', '脚本', '自动化', 'GitHub'],
    design: ['设计', 'UI', 'UX', '界面', '视觉', '品牌', 'Logo', '排版', '配色', '原型', '动效', '图标'],
    marketing: ['营销', '推广', '增长', '运营', '投放', '广告', 'SEO', '社交', '内容', '获客', '转化', '用户', '品牌', '传播'],
    research: ['调研', '分析', '研究', '评估', '对比', '报告', '数据', '市场', '竞品']
  };

  // Gather all text from tasks
  const allText = result.tasks.map(t =>
    `${t.name} ${t.description || ''} ${t.agent || ''} ${(t.subtasks || []).map(s => s.text || s).join(' ')}`
  ).join(' ');

  // Detect matched snippet types
  const matchedTypes = {};
  for (const [type, keywords] of Object.entries(keywordMap)) {
    const matchCount = keywords.filter(kw => allText.includes(kw)).length;
    if (matchCount >= 2) matchedTypes[type] = matchCount;
  }

  // Score each template
  const scored = allTemplates.map(template => {
    let score = 0;
    const snippetMatches = [];

    // Check prompt snippets match
    if (template.promptSnippets) {
      for (const [type, snippet] of Object.entries(template.promptSnippets)) {
        if (matchedTypes[type]) {
          score += matchedTypes[type];
          snippetMatches.push(type);
        }
      }
    }

    // Check tag matches
    if (template.tags) {
      for (const tag of template.tags) {
        if (allText.includes(tag)) score += 3;
      }
    }

    // Check name/desc match
    if (allText.includes(template.name)) score += 5;

    // Boost templates user has used before
    if (usage[template.id]) score += 2;

    return { template, score, snippetMatches };
  });

  // Filter and sort
  const topTemplates = scored
    .filter(s => s.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  // Mark tasks that have matching snippets
  const taskSnippetMap = {};
  result.tasks.forEach((task, idx) => {
    const taskText = `${task.name} ${task.description || ''} ${task.agent || ''}`;
    const matched = [];
    for (const [type, keywords] of Object.entries(keywordMap)) {
      if (keywords.some(kw => taskText.includes(kw))) {
        matched.push(type);
      }
    }
    if (matched.length > 0) taskSnippetMap[idx] = matched;
  });

  return {
    templates: topTemplates,
    snippets: taskSnippetMap,
    matchedTypes
  };
}

function renderRecommendations(recs) {
  const panel = document.getElementById('recommendPanel');
  const grid = document.getElementById('recGrid');

  if (!recs.templates.length) {
    panel.style.display = 'none';
    return;
  }

  const snippetTypeLabels = { coding: '编程', design: '设计', marketing: '营销', research: '调研' };

  grid.innerHTML = recs.templates.map(({ template, score, snippetMatches }) => {
    const relevance = score >= 10 ? '高匹配' : score >= 5 ? '中匹配' : '低匹配';
    return `<div class="rec-card">
      <div class="rec-card-header">
        <span class="rec-card-icon">${template.icon || '📋'}</span>
        <span class="rec-card-name">${esc(template.name)}</span>
        <span class="rec-card-relevance">${relevance}</span>
      </div>
      <div class="rec-card-desc">${esc(template.desc || '')}</div>
      <div class="rec-card-snippets">
        ${snippetMatches.map(type =>
          `<span class="rec-snippet-tag">${snippetTypeLabels[type] || type} Prompt</span>`
        ).join('')}
      </div>
      <button class="rec-card-btn" onclick="applySkillSnippets('${esc(template.id)}')">应用此 Skill</button>
    </div>`;
  }).join('');

  panel.style.display = 'block';
}

function applySkillSnippets(templateId) {
  const all = getAllTemplates();
  const template = all.find(t => t.id === templateId);
  if (!template || !template.promptSnippets || !currentResult) return;

  // For each task, check if a snippet category matches
  const keywordMap = {
    coding: ['编程', '代码', '开发', '前端', '后端', 'API', '数据库', '部署', 'SDK', '插件'],
    design: ['设计', 'UI', 'UX', '界面', '视觉', '品牌', 'Logo'],
    marketing: ['营销', '推广', '增长', '运营', 'SEO', '获客', '传播'],
    research: ['调研', '分析', '研究', '评估', '市场', '竞品']
  };

  let applied = 0;
  currentResult.tasks.forEach(task => {
    const taskText = `${task.name} ${task.description || ''} ${task.agent || ''}`;
    for (const [type, keywords] of Object.entries(keywordMap)) {
      if (keywords.some(kw => taskText.includes(kw)) && template.promptSnippets[type]) {
        // Append snippet to prompt_hint
        const snippet = template.promptSnippets[type];
        if (!task.prompt_hint) {
          task.prompt_hint = snippet;
        } else if (!task.prompt_hint.includes(snippet.slice(0, 30))) {
          task.prompt_hint += '\n\n---\n\n' + snippet;
        }
        applied++;
        break; // One snippet per task
      }
    }
  });

  if (applied > 0) {
    renderTaskTree(currentResult);
    toast(`已为 ${applied} 个任务应用 Prompt 片段`, 'success');
  } else {
    toast('没有找到匹配的任务', 'info');
  }
}

// ===== Render with Enhanced Prompt & Skill Display =====
function renderTaskTree(result) {
  document.getElementById('resultTitle').textContent = result.title;
  if (result.summary) {
    document.getElementById('resultTitle').insertAdjacentHTML('afterend',
      document.getElementById('resultSummary')
        ? ''
        : `<p class="result-summary" id="resultSummary">${esc(result.summary)}</p>`
    );
    const sumEl = document.getElementById('resultSummary');
    if (sumEl) sumEl.textContent = result.summary;
  }

  const container = document.getElementById('taskTree');
  container.innerHTML = '';
  const limits = getTierLimits();

  // Get snippet matches for badge display
  const recs = recommendSkills(result);
  const snippetMap = recs.snippets || {};

  // Ensure each task has status/assignedAgent
  result.tasks.forEach(task => {
    if (!task.taskStatus) task.taskStatus = 'pending';
    if (!task.assignedAgent) task.assignedAgent = '';
  });

  const STATUS_LABELS = { pending:'待处理', assigned:'已分配', in_progress:'进行中', review:'待验收', done:'已完成' };
  const STATUS_COLORS = { pending:'status-pending', assigned:'status-assigned', in_progress:'status-inprogress', review:'status-review', done:'status-done' };

  const builtinAgents = ['ChatGPT','Claude','Cursor','Midjourney','Perplexity','Dify','Coze'];
  const allAgentNames = [...new Set([...builtinAgents, ...myAgents.map(a => a.name)])];
  const agentOptions = allAgentNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');

  result.tasks.forEach((task, idx) => {
    const node = document.createElement('div');
    node.className = 'task-node';
    const hasPrompt = task.prompt_hint && task.prompt_hint.length > 5;
    const hasSnippetMatch = snippetMap[idx] && snippetMap[idx].length > 0;
    const completedSubs = (task.subtasks || []).filter(s => s.done).length;
    const totalSubs = (task.subtasks || []).length;
    const subPct = totalSubs > 0 ? Math.round(completedSubs / totalSubs * 100) : 0;
    const statusLabel = STATUS_LABELS[task.taskStatus] || '待处理';
    const statusColor = STATUS_COLORS[task.taskStatus] || 'status-pending';

    node.innerHTML = `
      <div class="task-header" onclick="toggleTaskBody('task-${idx}')">
        <span class="task-number">${idx + 1}</span>
        <div class="task-info">
          <div class="task-name">${esc(task.name)}</div>
          <div class="task-agent">${esc(task.agent || '通用AI')}</div>
          ${totalSubs > 0 ? `<div class="task-progress-bar"><div class="task-progress-fill" style="width:${subPct}%"></div><span class="task-progress-text">${completedSubs}/${totalSubs}</span></div>` : ''}
        </div>
        <div class="task-badges">
          <span class="task-status-badge ${statusColor}" onclick="event.stopPropagation()">${statusLabel}</span>
          ${task.assignedAgent ? `<span class="task-assigned-badge">${esc(task.assignedAgent)}</span>` : ''}
          ${hasPrompt ? '<span class="task-has-prompt">Prompt</span>' : ''}
          ${hasSnippetMatch ? '<span class="task-has-snippet">💡 相关 Prompt</span>' : ''}
        </div>
        <div class="task-actions">
          <button class="dispatch-btn" onclick="event.stopPropagation(); dispatchTask(${idx})" title="派发给Agent">🚀 派发</button>
          <button class="icon-btn" onclick="event.stopPropagation(); editTask(${idx})" title="编辑">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </button>
          ${limits.canRefine ? `<button class="icon-btn" onclick="event.stopPropagation(); refineTask(${idx})" title="AI再细化">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          </button>` : `<button class="icon-btn locked" onclick="event.stopPropagation(); showUpgrade()" title="升级解锁细化">🔒</button>`}
        </div>
      </div>
      <div class="task-body" id="task-${idx}">
        <!-- Status + Agent controls -->
        <div class="task-controls-row">
          <div class="task-control-group">
            <label class="task-ctrl-label">状态</label>
            <select class="task-status-select" onchange="setTaskStatus(${idx}, this.value)">
              <option value="pending" ${task.taskStatus==='pending'?'selected':''}>⬜ 待处理</option>
              <option value="assigned" ${task.taskStatus==='assigned'?'selected':''}>🔵 已分配</option>
              <option value="in_progress" ${task.taskStatus==='in_progress'?'selected':''}>🟠 进行中</option>
              <option value="review" ${task.taskStatus==='review'?'selected':''}>🟣 待验收</option>
              <option value="done" ${task.taskStatus==='done'?'selected':''}>✅ 已完成</option>
            </select>
          </div>
          <div class="task-control-group">
            <label class="task-ctrl-label">指派 Agent</label>
            <select class="task-agent-select" onchange="setTaskAgent(${idx}, this.value)">
              <option value="">未指派</option>
              ${agentOptions}
            </select>
          </div>
        </div>
        <div class="task-detail">${esc(task.description || '')}</div>
        ${hasPrompt ? `
          <div class="prompt-card">
            <div class="prompt-card-header">
              <span class="prompt-card-label">📋 Prompt 指令 — 直接复制到 ${esc(task.agent || 'AI工具')} 使用</span>
              <button class="prompt-copy-btn" onclick="event.stopPropagation(); copyPrompt(${idx})">复制</button>
            </div>
            <pre class="prompt-card-content" id="prompt-${idx}">${esc(task.prompt_hint)}</pre>
          </div>
        ` : ''}
        ${task.output ? `<div class="task-detail output-box"><span class="accent">📦 预期产出:</span> ${esc(task.output)}</div>` : ''}
        ${renderSubtasks(task.subtasks || [], idx)}
        <div class="task-edit-area" id="edit-${idx}" style="display:none">
          <textarea rows="3" id="editText-${idx}">${esc(task.description || '')}</textarea>
          <div class="task-edit-actions">
            <button class="secondary-btn" onclick="cancelEdit(${idx})">取消</button>
            <button class="primary-btn small" onclick="saveEdit(${idx})">保存</button>
          </div>
        </div>
      </div>`;
    container.appendChild(node);

    // Set the select value for assignedAgent
    const agentSel = node.querySelector('.task-agent-select');
    if (agentSel && task.assignedAgent) agentSel.value = task.assignedAgent;
  });
}

function setTaskStatus(idx, status) {
  if (!currentResult) return;
  currentResult.tasks[idx].taskStatus = status;
  renderTaskTree(currentResult);
  // Re-save if this task is in savedTasks
  syncKanbanFromCurrentResult();
}

function setTaskAgent(idx, agentName) {
  if (!currentResult) return;
  currentResult.tasks[idx].assignedAgent = agentName;
  if (agentName && currentResult.tasks[idx].taskStatus === 'pending') {
    currentResult.tasks[idx].taskStatus = 'assigned';
  }
  renderTaskTree(currentResult);
  syncKanbanFromCurrentResult();
}

function copyPrompt(idx) {
  const el = document.getElementById(`prompt-${idx}`);
  if (el) {
    const text = el.textContent;
    navigator.clipboard.writeText(text);
    // Record in memory
    const taskName = currentResult?.tasks?.[idx]?.name || '';
    Memory.recordPromptCopy(text, taskName);
    toast('Prompt 已复制到剪贴板', 'success');
  }
}

function renderSubtasks(subtasks, parentIdx) {
  if (!subtasks?.length) return '';
  const limits = getTierLimits();
  return `<div class="task-subtasks">${subtasks.map((st, i) => `
    <div class="subtask-item">
      <input type="checkbox" class="subtask-check">
      <span class="subtask-text">${esc(st.text || st)}${st.agent ? ` <span class="accent-sm">[${esc(st.agent)}]</span>` : ''}</span>
      ${limits.canRefine
        ? `<button class="subtask-refine-btn" onclick="refineSubtask(${parentIdx}, ${i})">细化</button>`
        : `<button class="subtask-refine-btn locked" onclick="showUpgrade()">🔒</button>`}
    </div>`).join('')}</div>`;
}

function toggleTaskBody(id) { document.getElementById(id).classList.toggle('open'); }
function editTask(idx) { document.getElementById(`task-${idx}`).classList.add('open'); document.getElementById(`edit-${idx}`).style.display = 'block'; }
function cancelEdit(idx) { document.getElementById(`edit-${idx}`).style.display = 'none'; }
function saveEdit(idx) { currentResult.tasks[idx].description = document.getElementById(`editText-${idx}`).value; renderTaskTree(currentResult); toast('已保存', 'success'); }

// ===== Refine (Pro only) =====
async function refineTask(idx) {
  if (!getTierLimits().canRefine) { showUpgrade(); return; }
  const task = currentResult.tasks[idx];
  toast('正在细化...', 'info');
  const r = await window.api.callLLM({
    messages: [
      { role:'system', content:'你是TaskPilot细化助手。进一步细化子步骤，每个子步骤具体到可直接执行，标注AI工具，并为每个任务提供详细的Prompt指令。输出JSON：{"name":"","description":"","agent":"","prompt_hint":"详细的Prompt指令","subtasks":[{"text":"","agent":""}]}只输出JSON。' },
      { role:'user', content:`细化：${task.name}\n描述：${task.description}\n上下文：${currentResult.originalInput}` }
    ], config: config.llm
  });
  if (r.success) {
    try {
      const c = r.content.replace(/```json?\s*/g,'').replace(/```\s*/g,'').trim();
      const ref = JSON.parse(c.match(/\{[\s\S]*\}/)?.[0] || c);
      currentResult.tasks[idx] = { ...task, ...ref };
      renderTaskTree(currentResult); toast('已细化', 'success');
    } catch(e) { toast('解析失败', 'error'); }
  } else { toast('失败: ' + r.error, 'error'); }
}

async function refineSubtask(parentIdx, subIdx) {
  if (!getTierLimits().canRefine) { showUpgrade(); return; }
  const task = currentResult.tasks[parentIdx];
  const st = task.subtasks[subIdx];
  toast('正在细化子任务...', 'info');
  const r = await window.api.callLLM({
    messages: [
      { role:'system', content:'把子步骤拆解成3-5个更具体的步骤。输出JSON数组：[{"text":"","agent":""}]只输出数组。' },
      { role:'user', content:`父任务：${task.name}\n子步骤：${st.text||st}\n上下文：${currentResult.originalInput}` }
    ], config: config.llm
  });
  if (r.success) {
    try {
      const c = r.content.replace(/```json?\s*/g,'').replace(/```\s*/g,'').trim();
      const ns = JSON.parse(c.match(/\[[\s\S]*\]/)?.[0] || c);
      task.subtasks.splice(subIdx, 1, ...ns);
      renderTaskTree(currentResult); toast('已细化', 'success');
    } catch(e) { toast('解析失败', 'error'); }
  }
}

async function refineAll() {
  if (!getTierLimits().canRefine) { showUpgrade(); return; }
  if (!currentResult) return;
  toast('整体细化中...', 'info');
  const r = await window.api.callLLM({
    messages: [
      { role:'system', content: buildSystemPrompt('deep') },
      { role:'user', content:`在此基础上细化：\n原始需求：${currentResult.originalInput}\n当前拆解：${JSON.stringify(currentResult.tasks)}` }
    ], config: config.llm
  });
  if (r.success) {
    const p = parseTaskResult(r.content, currentResult.originalInput);
    currentResult.tasks = p.tasks; currentResult.title = p.title || currentResult.title;
    renderTaskTree(currentResult); toast('已细化', 'success');
  } else { toast('失败', 'error'); }
}

// ===== EXPORT SYSTEM (3 formats) =====
function showExportModal() {
  if (!currentResult) return;
  document.getElementById('exportModal').style.display = 'flex';
}

function hideExportModal() {
  document.getElementById('exportModal').style.display = 'none';
}

function exportAs(format) {
  if (!currentResult) return;

  let output = '';

  switch (format) {
    case 'markdown':
      output = exportMarkdown();
      break;
    case 'json':
      output = exportJSON();
      break;
    case 'notion':
      output = exportNotion();
      break;
  }

  navigator.clipboard.writeText(output).then(() => {
    hideExportModal();
    const formatLabels = { markdown: 'Markdown', json: 'JSON', notion: 'Notion' };
    toast(`已复制 ${formatLabels[format]} 格式到剪贴板`, 'success');
  });
}

function exportMarkdown() {
  let md = `# ${currentResult.title}\n\n> ${currentResult.summary}\n\n---\n\n`;
  currentResult.tasks.forEach((t, i) => {
    md += `## ${i+1}. ${t.name}\n\n**AI 工具:** ${t.agent||'通用AI'}\n\n${t.description}\n\n`;
    if (t.prompt_hint) md += `**Prompt 指令:**\n\`\`\`\n${t.prompt_hint}\n\`\`\`\n\n`;
    if (t.output) md += `**产出:** ${t.output}\n\n`;
    if (t.subtasks?.length) { md += `### 子步骤\n\n`; t.subtasks.forEach(s => { md += `- [ ] ${s.text||s}${s.agent?` [${s.agent}]`:''}\n`; }); md += '\n'; }
    md += '---\n\n';
  });
  return md;
}

function exportJSON() {
  return JSON.stringify({
    title: currentResult.title,
    summary: currentResult.summary,
    createdAt: currentResult.createdAt,
    tasks: currentResult.tasks.map(t => ({
      id: t.id,
      name: t.name,
      description: t.description,
      agent: t.agent,
      prompt_hint: t.prompt_hint || '',
      output: t.output || '',
      subtasks: (t.subtasks || []).map(s => ({
        text: s.text || s,
        agent: s.agent || ''
      }))
    }))
  }, null, 2);
}

function exportNotion() {
  let notion = `# ${currentResult.title}\n\n${currentResult.summary}\n\n`;
  currentResult.tasks.forEach((t, i) => {
    // Notion toggle block syntax
    notion += `- ${i+1}. **${t.name}** — ${t.agent || '通用AI'}\n`;
    notion += `    ${t.description || ''}\n`;
    if (t.prompt_hint) {
      notion += `    **Prompt 指令:**\n`;
      notion += `    \`\`\`\n    ${t.prompt_hint.replace(/\n/g, '\n    ')}\n    \`\`\`\n`;
    }
    if (t.output) notion += `    **产出:** ${t.output}\n`;
    if (t.subtasks?.length) {
      t.subtasks.forEach(s => {
        notion += `    - [ ] ${s.text || s}${s.agent ? ` [${s.agent}]` : ''}\n`;
      });
    }
    notion += '\n';
  });
  return notion;
}

// Keep legacy exportTasks for backward compat
function exportTasks() {
  showExportModal();
}

// ===== Save / Export =====
async function saveCurrentTask() {
  if (!currentResult) return;
  const limits = getTierLimits();
  if (limits.maxTasks !== Infinity && savedTasks.length >= limits.maxTasks) {
    toast(`最多保存 ${limits.maxTasks} 个任务，请升级`, 'info'); showUpgrade(); return;
  }
  savedTasks.push({ ...currentResult });
  await window.api.saveTasks(savedTasks);
  document.getElementById('taskCount').textContent = savedTasks.length;
  renderSavedTasks('all');
  toast('已保存', 'success');
}

// ===== Saved Tasks =====
function renderSavedTasks(filter) {
  const c = document.getElementById('savedTasksList');
  let f = savedTasks;
  if (filter === 'active') f = savedTasks.filter(t => t.status === 'active');
  if (filter === 'completed') f = savedTasks.filter(t => t.status === 'completed');
  if (!f.length) {
    c.innerHTML = `<div class="empty-state"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.3"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg><p>暂无任务</p></div>`;
    return;
  }
  c.innerHTML = f.map(task => {
    const ri = savedTasks.indexOf(task);
    return `<div class="saved-task-card" onclick="loadSavedTask(${ri})">
      <div class="saved-task-title">${esc(task.title)}</div>
      <div class="saved-task-meta"><span>${new Date(task.createdAt).toLocaleDateString('zh-CN')}</span><span>${task.tasks?.length||0} 个任务</span>
      <span class="del-btn" onclick="event.stopPropagation();deleteSavedTask(${ri})">删除</span></div></div>`;
  }).join('');
}

function loadSavedTask(idx) {
  currentResult = savedTasks[idx];
  renderTaskTree(currentResult);
  document.getElementById('resultArea').style.display = 'block';
  document.getElementById('ideaInput').value = currentResult.originalInput || '';
  switchView('composer');
  // Run recommendations
  const recs = recommendSkills(currentResult);
  renderRecommendations(recs);
}

async function deleteSavedTask(idx) {
  savedTasks.splice(idx, 1);
  await window.api.saveTasks(savedTasks);
  document.getElementById('taskCount').textContent = savedTasks.length;
  renderSavedTasks('all'); toast('已删除', 'success');
}

// ===== License =====
async function activateLicense() {
  const key = document.getElementById('licenseKeyInput').value.trim();
  if (!key) { toast('请输入 License Key', 'error'); return; }
  const el = document.getElementById('licenseResult');
  el.textContent = '验证中...';
  const result = await window.api.verifyLicense(key);
  if (result.success) {
    license = result; el.textContent = '✓ 激活成功'; el.className = 'test-result ok';
    updateUI(); toast('已激活', 'success');
  } else {
    if (key.startsWith('TP-') && key.length >= 16) {
      license = { key, tier: 'pro', activated: true, activatedAt: new Date().toISOString() };
      _store.tp_license = license;
      el.textContent = '✓ 激活成功'; el.className = 'test-result ok';
      updateUI(); toast('已激活', 'success');
    } else { el.textContent = '✗ 无效Key'; el.className = 'test-result err'; }
  }
}

function showUpgrade() { document.getElementById('upgradeModal').style.display = 'flex'; }
function hideUpgrade() { document.getElementById('upgradeModal').style.display = 'none'; }
function handlePurchase(tier) {
  window.open('https://www.perplexity.ai/computer/a/taskpilot-guan-wang-IW_6zpiQQs.GI9Je3r0SMQ#pricing', '_blank');
  toast('请前往官网完成购买', 'info');
}

// ===== Utils =====
function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
function toast(msg, type='info') {
  const ex = document.querySelector('.toast'); if(ex) ex.remove();
  const el = document.createElement('div'); el.className = `toast ${type}`; el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.remove(), 3000);
}

// ===== Agent Config =====
let myAgents = [
  { name: 'ChatGPT', type: 'writing' },
  { name: 'Claude', type: 'writing' },
  { name: 'Cursor', type: 'coding' },
  { name: 'Midjourney', type: 'image' },
  { name: 'Perplexity', type: 'research' }
];

const AGENT_TYPE_LABELS = {
  coding: '编程', writing: '写作', image: '图像',
  research: '调研', workflow: '工作流', design: '设计', custom: '自定义'
};

function renderAgentList() {
  const el = document.getElementById('agentList');
  if (!el) return;
  el.innerHTML = myAgents.map((a, i) => `
    <div class="agent-tag">
      <span>${esc(a.name)}</span>
      <span class="agent-tag-type">${AGENT_TYPE_LABELS[a.type] || a.type}</span>
      <button class="agent-tag-remove" onclick="removeAgent(${i})">&times;</button>
    </div>
  `).join('');
}

function addAgent() {
  const nameEl = document.getElementById('newAgentName');
  const typeEl = document.getElementById('newAgentType');
  const name = nameEl.value.trim();
  if (!name) { toast('请输入工具名称', 'error'); return; }
  if (myAgents.find(a => a.name.toLowerCase() === name.toLowerCase())) {
    toast('该工具已存在', 'error'); return;
  }
  myAgents.push({ name, type: typeEl.value });
  nameEl.value = '';
  renderAgentList();
  saveAgentConfig();
  toast(`已添加 ${name}`, 'success');
}

function removeAgent(idx) {
  myAgents.splice(idx, 1);
  renderAgentList();
  saveAgentConfig();
}

function saveAgentConfig() {
  _store.tp_agents = myAgents;
}

function getAgentPromptInjection() {
  if (!myAgents.length) return '';
  const list = myAgents.map(a => `- ${a.name}（${AGENT_TYPE_LABELS[a.type] || a.type}）`).join('\n');
  return `\n\n用户当前可用的 AI 工具（优先分配这些工具）：\n${list}\n请优先使用以上工具进行任务分配。如果某个任务需要用户没有的工具，也可以推荐，但要标注"需新增"。`;
}

// Patch buildSystemPrompt to include agent list
const _origBuildSystemPrompt = buildSystemPrompt;
buildSystemPrompt = function(depth) {
  return _origBuildSystemPrompt(depth) + getAgentPromptInjection();
};

// Init agent list on DOM ready
setTimeout(() => { renderAgentList(); }, 500);

// ===== TaskPilot v3.0 — New Features =====

// ===== FEATURE 1: Local Model Support =====

let wizConnMode = 'cloud';
let cfgConnMode = 'cloud';

function setWizConnMode(mode) {
  wizConnMode = mode;
  const localEl = document.getElementById('wizLocalPresets');
  const apiKeyGroup = document.getElementById('wizApiKeyGroup');
  const cloudBtn = document.getElementById('wizModeCloud');
  const localBtn = document.getElementById('wizModeLocal');
  if (mode === 'local') {
    localEl.style.display = 'block';
    apiKeyGroup.style.display = 'none';
    document.getElementById('wizApiKey').value = 'local-model';
    cloudBtn.classList.remove('active');
    localBtn.classList.add('active');
  } else {
    localEl.style.display = 'none';
    apiKeyGroup.style.display = 'block';
    document.getElementById('wizApiKey').value = '';
    cloudBtn.classList.add('active');
    localBtn.classList.remove('active');
  }
}

function applyLocalPreset(type) {
  if (type === 'ollama') {
    document.getElementById('wizBaseUrl').value = 'http://localhost:11434';
    document.getElementById('wizModel').value = 'llama3';
    document.getElementById('wizApiKey').value = 'ollama';
  } else {
    document.getElementById('wizBaseUrl').value = 'http://localhost:1234';
    document.getElementById('wizModel').value = 'local-model';
    document.getElementById('wizApiKey').value = 'lm-studio';
  }
}

async function autoDetectLocal() {
  const resultEl = document.getElementById('wizDetectResult');
  resultEl.textContent = '检测中...';
  resultEl.className = 'local-detect-result';
  const found = await detectLocalModels(resultEl);
  if (found) {
    document.getElementById('wizNextBtn').disabled = false;
    document.getElementById('wizNextBtn').classList.add('ready');
  }
}

async function detectLocalModels(resultEl) {
  // Try Ollama
  try {
    const r = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      const models = (data.models || []).map(m => m.name);
      if (models.length > 0) {
        document.getElementById('wizBaseUrl').value = 'http://localhost:11434';
        document.getElementById('wizModel').value = models[0];
        document.getElementById('wizApiKey').value = 'ollama';
        if (resultEl) {
          resultEl.textContent = `✓ 已检测到 Ollama (${models.length} 个模型): ${models.slice(0,3).join(', ')}`;
          resultEl.className = 'local-detect-result ok';
        }
        return true;
      }
    }
  } catch(e) {}
  // Try LM Studio
  try {
    const r = await fetch('http://localhost:1234/v1/models', { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      const models = (data.data || []).map(m => m.id);
      if (models.length > 0) {
        document.getElementById('wizBaseUrl').value = 'http://localhost:1234';
        document.getElementById('wizModel').value = models[0];
        document.getElementById('wizApiKey').value = 'lm-studio';
        if (resultEl) {
          resultEl.textContent = `✓ 已检测到 LM Studio (${models.length} 个模型): ${models.slice(0,3).join(', ')}`;
          resultEl.className = 'local-detect-result ok';
        }
        return true;
      }
    }
  } catch(e) {}
  if (resultEl) {
    resultEl.textContent = '✗ 未检测到本地服务，请确保 Ollama 或 LM Studio 已运行';
    resultEl.className = 'local-detect-result err';
  }
  return false;
}

// Settings page local model functions
function setCfgConnMode(mode) {
  cfgConnMode = mode;
  const localEl = document.getElementById('cfgLocalPresets');
  const apiKeyGroup = document.getElementById('cfgApiKeyGroup');
  const cloudBtn = document.getElementById('cfgModeCloud');
  const localBtn = document.getElementById('cfgModeLocal');
  if (mode === 'local') {
    localEl.style.display = 'block';
    apiKeyGroup.style.display = 'none';
    document.getElementById('cfgApiKey').value = 'local-model';
    cloudBtn.classList.remove('active');
    localBtn.classList.add('active');
  } else {
    localEl.style.display = 'block';
    apiKeyGroup.style.display = 'block';
    cloudBtn.classList.add('active');
    localBtn.classList.remove('active');
    document.getElementById('cfgLocalPresets').style.display = 'none';
  }
}

function applyCfgLocalPreset(type) {
  if (type === 'ollama') {
    document.getElementById('cfgBaseUrl').value = 'http://localhost:11434';
    document.getElementById('cfgModel').value = 'llama3';
    document.getElementById('cfgApiKey').value = 'ollama';
  } else {
    document.getElementById('cfgBaseUrl').value = 'http://localhost:1234';
    document.getElementById('cfgModel').value = 'local-model';
    document.getElementById('cfgApiKey').value = 'lm-studio';
  }
  saveConfig();
}

async function autoDetectLocalCfg() {
  const resultEl = document.getElementById('cfgDetectResult');
  resultEl.textContent = '检测中...';
  const found = await detectLocalModelsCfg(resultEl);
  if (found) saveConfig();
}

async function detectLocalModelsCfg(resultEl) {
  try {
    const r = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      const models = (data.models || []).map(m => m.name);
      if (models.length > 0) {
        document.getElementById('cfgBaseUrl').value = 'http://localhost:11434';
        document.getElementById('cfgModel').value = models[0];
        document.getElementById('cfgApiKey').value = 'ollama';
        if (resultEl) {
          resultEl.textContent = `✓ Ollama: ${models.slice(0,3).join(', ')}`;
          resultEl.className = 'local-detect-result ok';
        }
        return true;
      }
    }
  } catch(e) {}
  try {
    const r = await fetch('http://localhost:1234/v1/models', { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      const models = (data.data || []).map(m => m.id);
      if (models.length > 0) {
        document.getElementById('cfgBaseUrl').value = 'http://localhost:1234';
        document.getElementById('cfgModel').value = models[0];
        document.getElementById('cfgApiKey').value = 'lm-studio';
        if (resultEl) {
          resultEl.textContent = `✓ LM Studio: ${models.slice(0,3).join(', ')}`;
          resultEl.className = 'local-detect-result ok';
        }
        return true;
      }
    }
  } catch(e) {}
  if (resultEl) {
    resultEl.textContent = '✗ 未检测到本地服务';
    resultEl.className = 'local-detect-result err';
  }
  return false;
}

// ===== FEATURE 2: Task Execution Closed Loop =====

// 2a/2b: Status & Agent already handled in renderTaskTree above

// Sync kanban when task status changes from composer view
function syncKanbanFromCurrentResult() {
  if (!currentResult) return;
  const existing = savedTasks.findIndex(t => t.id === currentResult.id);
  if (existing >= 0) {
    savedTasks[existing] = JSON.parse(JSON.stringify(currentResult));
    window.api.saveTasks(savedTasks);
    renderKanban();
  }
}

// 2c: One-Click Dispatch
const AGENT_DISPATCH_CONFIG = {
  'ChatGPT': { type: 'web', url: 'https://chat.openai.com' },
  'Claude':  { type: 'web', url: 'https://claude.ai' },
  'Perplexity': { type: 'web', url: 'https://www.perplexity.ai' },
  'Cursor':  { type: 'ide', url: '' },
  'Midjourney': { type: 'web', url: 'https://www.midjourney.com/app/' },
  'Dify':    { type: 'api', url: '' },
  'Coze':    { type: 'web', url: 'https://www.coze.com' }
};

function buildTaskPrompt(task, projectTitle) {
  let prompt = `项目：${projectTitle || '未命名项目'}\n`;
  prompt += `任务：${task.name}\n`;
  if (task.description) prompt += `\n描述：\n${task.description}\n`;
  if (task.subtasks && task.subtasks.length > 0) {
    prompt += `\n子步骤：\n`;
    task.subtasks.forEach((s, i) => {
      prompt += `${i+1}. ${s.text || s}\n`;
    });
  }
  if (task.prompt_hint) {
    prompt += `\n具体指令：\n${task.prompt_hint}`;
  }
  if (task.output) prompt += `\n\n预期产出：${task.output}`;
  return prompt;
}

function buildCursorPrompt(task, projectTitle) {
  return `# Cursor Composer 任务\n\n**项目**: ${projectTitle || '未命名'}\n**任务**: ${task.name}\n\n${task.description || ''}\n\n${task.prompt_hint ? '## 具体要求\n' + task.prompt_hint : ''}\n\n${(task.subtasks||[]).length>0 ? '## 步骤\n'+(task.subtasks||[]).map((s,i)=>`${i+1}. ${s.text||s}`).join('\n') : ''}`;
}

function buildMJPrompt(task) {
  const hint = task.prompt_hint || task.description || task.name;
  return hint + ' --ar 16:9 --v 6';
}

function dispatchTask(idx) {
  if (!currentResult) return;
  const task = currentResult.tasks[idx];
  const agentName = task.assignedAgent || task.agent || '';

  if (!agentName) {
    toast('请先为该任务指派 Agent', 'error');
    return;
  }

  const cfg = AGENT_DISPATCH_CONFIG[agentName];
  // Check plugin registry for custom agents
  const plugin = PluginRegistry.plugins.find(p => p.name === agentName && p.enabled);

  if (plugin) {
    dispatchViaPlugin(plugin, task);
    return;
  }

  let prompt = '';
  if (agentName === 'Cursor') {
    prompt = buildCursorPrompt(task, currentResult.title);
  } else if (agentName === 'Midjourney') {
    prompt = buildMJPrompt(task);
  } else {
    prompt = buildTaskPrompt(task, currentResult.title);
  }

  // Copy to clipboard
  navigator.clipboard.writeText(prompt).then(() => {
    const url = cfg ? cfg.url : '';
    if (url) {
      window.open(url, '_blank');
      toast(`Prompt 已复制，正在打开 ${agentName}...`, 'success');
    } else {
      toast(`Prompt 已复制到剪贴板 (${agentName})`, 'success');
    }
    // Update task status
    if (task.taskStatus === 'pending' || task.taskStatus === 'assigned') {
      task.taskStatus = 'in_progress';
      renderTaskTree(currentResult);
      syncKanbanFromCurrentResult();
    }
    Memory.recordPromptCopy(prompt, task.name);
  }).catch(() => {
    toast('复制失败，请手动复制', 'error');
  });
}

// 2d: Kanban Rendering

function renderKanban() {
  const colIds = ['pending','assigned','in_progress','review','done'];
  const allKanbanTasks = [];

  // Gather all tasks from all saved results
  savedTasks.forEach(proj => {
    (proj.tasks || []).forEach(t => {
      allKanbanTasks.push({ task: t, project: proj });
    });
  });

  // Clear cols
  colIds.forEach(id => {
    const el = document.getElementById(`col-${id}`);
    if (el) el.innerHTML = '';
  });

  const counts = { pending:0, assigned:0, in_progress:0, review:0, done:0 };
  let totalTasks = allKanbanTasks.length;
  let doneTasks = 0;

  if (totalTasks === 0) {
    document.getElementById('kanbanEmpty').style.display = 'flex';
    document.getElementById('kanbanBoard').style.display = 'none';
  } else {
    document.getElementById('kanbanEmpty').style.display = 'none';
    document.getElementById('kanbanBoard').style.display = 'flex';
  }

  allKanbanTasks.forEach(({ task, project }) => {
    const status = task.taskStatus || 'pending';
    counts[status] = (counts[status] || 0) + 1;
    if (status === 'done') doneTasks++;

    const colEl = document.getElementById(`col-${status}`);
    if (!colEl) return;

    const card = document.createElement('div');
    card.className = 'kanban-card';
    const agentBadge = task.assignedAgent ? `<span class="kanban-agent-badge">${esc(task.assignedAgent)}</span>` : '';
    const subtasksDone = (task.subtasks || []).filter(s => s.done).length;
    const subtasksTotal = (task.subtasks || []).length;
    const progressBar = subtasksTotal > 0
      ? `<div class="kanban-card-progress"><div class="kanban-card-progress-fill" style="width:${Math.round(subtasksDone/subtasksTotal*100)}%"></div></div>`
      : '';

    card.innerHTML = `
      <div class="kanban-card-title">${esc(task.name)}</div>
      <div class="kanban-card-meta">
        <span class="kanban-card-project">${esc(project.title || '项目')}</span>
        ${agentBadge}
      </div>
      ${progressBar}
      <div class="kanban-card-actions">
        <select class="kanban-status-select" onchange="changeKanbanStatus(event, '${esc(project.id)}', ${esc(String(task.id||0))}, '${esc(task.name)}', this.value)">
          <option value="pending" ${status==='pending'?'selected':''}>待处理</option>
          <option value="assigned" ${status==='assigned'?'selected':''}>已分配</option>
          <option value="in_progress" ${status==='in_progress'?'selected':''}>进行中</option>
          <option value="review" ${status==='review'?'selected':''}>待验收</option>
          <option value="done" ${status==='done'?'selected':''}>已完成</option>
        </select>
      </div>`;
    colEl.appendChild(card);
  });

  // Update counts
  colIds.forEach(id => {
    const el = document.getElementById(`col-count-${id}`);
    if (el) el.textContent = counts[id] || 0;
  });

  // Update progress bar
  const pct = totalTasks > 0 ? Math.round(doneTasks / totalTasks * 100) : 0;
  const progLabel = document.getElementById('kanbanProgressLabel');
  const progFill = document.getElementById('kanbanProgressFill');
  if (progLabel) progLabel.textContent = `项目进度: ${doneTasks}/${totalTasks} 已完成 (${pct}%)`;
  if (progFill) progFill.style.width = pct + '%';
}

function changeKanbanStatus(event, projectId, taskId, taskName, newStatus) {
  event.stopPropagation();
  const proj = savedTasks.find(p => p.id === projectId);
  if (!proj) return;
  const task = (proj.tasks || []).find(t => t.name === taskName);
  if (!task) return;
  task.taskStatus = newStatus;
  window.api.saveTasks(savedTasks);
  renderKanban();
  // Sync to currentResult if active
  if (currentResult && currentResult.id === projectId) {
    const ct = currentResult.tasks.find(t => t.name === taskName);
    if (ct) ct.taskStatus = newStatus;
  }
}

function filterKanbanProjects(btn, filter) {
  // Future: filter by project
}

// Override updateUI to also render kanban
const _origUpdateUI = updateUI;
// Wrap switchView to render kanban when switching to tasks
const _origSwitchView = switchView;
switchView = function(view) {
  _origSwitchView(view);
  if (view === 'tasks') renderKanban();
};

// Override saveCurrentTask to also render kanban after save
const _origSaveCurrentTask = saveCurrentTask;
saveCurrentTask = async function() {
  await _origSaveCurrentTask();
  renderKanban();
};

// Also ensure renderSavedTasks still works (for backward compat)
function renderSavedTasks(filter) {
  renderKanban();
}

// 2e: Batch Dispatch
function showBatchDispatch() {
  if (!currentResult || !currentResult.tasks.length) {
    toast('请先拆解任务', 'error');
    return;
  }

  // Group by assigned agent
  const agentGroups = {};
  currentResult.tasks.forEach(task => {
    const ag = task.assignedAgent || task.agent || '未指派';
    if (!agentGroups[ag]) agentGroups[ag] = [];
    agentGroups[ag].push(task);
  });

  const listEl = document.getElementById('batchDispatchList');
  listEl.innerHTML = '';

  Object.entries(agentGroups).forEach(([agentName, tasks]) => {
    const prompt = tasks.map((t, i) =>
      `【任务 ${i+1}】${t.name}\n${t.description||''}\n${t.prompt_hint ? '\n指令:\n'+t.prompt_hint : ''}`
    ).join('\n\n---\n\n');

    const fullPrompt = `项目：${currentResult.title}\n\n` + prompt;

    const item = document.createElement('div');
    item.className = 'batch-dispatch-item';
    const cfg = AGENT_DISPATCH_CONFIG[agentName];
    const typeTag = cfg ? (cfg.type === 'web' ? '🌐' : cfg.type === 'ide' ? '🖥️' : '🔌') : '📋';

    item.innerHTML = `
      <div class="batch-dispatch-header">
        <span class="batch-dispatch-agent">${typeTag} ${esc(agentName)}</span>
        <span class="batch-dispatch-count">${tasks.length} 个任务</span>
        <button class="prompt-copy-btn" onclick="copyBatchPrompt(this, ${JSON.stringify(fullPrompt).replace(/"/g, '&quot;')}, '${esc(agentName)}')">复制</button>
        ${cfg && cfg.url ? `<button class="secondary-btn small" onclick="window.open('${cfg.url}', '_blank')">打开</button>` : ''}
      </div>
      <pre class="batch-prompt-preview">${esc(fullPrompt.slice(0, 300))}${fullPrompt.length > 300 ? '...' : ''}</pre>`;
    listEl.appendChild(item);
  });

  document.getElementById('batchDispatchModal').style.display = 'flex';
}

function hideBatchDispatch() {
  document.getElementById('batchDispatchModal').style.display = 'none';
}

function copyBatchPrompt(btn, prompt, agentName) {
  navigator.clipboard.writeText(prompt).then(() => {
    toast(`已复制 ${agentName} 的 Prompt`, 'success');
    btn.textContent = '✓ 已复制';
    setTimeout(() => { btn.textContent = '复制'; }, 2000);
  });
}


// ===== FEATURE 3: Simplified Mode =====

let isEasyMode = false;

function toggleEasyMode() {
  isEasyMode = !isEasyMode;
  const label = document.getElementById('modeToggleLabel');
  if (isEasyMode) {
    document.body.classList.add('easy-mode');
    label.textContent = '🔧 专业模式';
    document.getElementById('easyScenarios').style.display = 'block';
    toast('已切换到简易模式', 'info');
  } else {
    document.body.classList.remove('easy-mode');
    label.textContent = '🚀 简易模式';
    document.getElementById('easyScenarios').style.display = 'none';
    toast('已切换到专业模式', 'info');
  }
  _storageSet('tp_easy_mode', isEasyMode ? '1' : '0');
}

const SCENARIO_PROMPTS = {
  shop: '我想从零开始开一个网店，需要：选品定位（目标用户、竞品分析、利润空间）、开店平台选择（淘宝/京东/拼多多/独立站）、店铺装修和视觉设计、首批产品上架和详情页制作、获取第一批订单的推广方案、客服和售后体系搭建。目标是3个月内达到月销1万元。',
  miniapp: '我想做一个微信小程序，需要：功能需求分析和产品原型设计、技术选型（原生/Taro/uni-app）、UI设计和视觉规范、前端开发和后端接口、微信审核材料准备和上线流程、用户获取和推广方案。目标是2个月内上线并获取第一批用户。',
  bizplan: '我需要写一份完整的商业计划书用于融资，需要：行业背景和市场规模分析（TAM/SAM/SOM）、核心痛点和解决方案、产品功能介绍和竞争壁垒、商业模式和盈利路径、团队介绍、3年财务预测（收入/成本/利润）、融资需求和资金使用计划、制作15页以内的Pitch Deck。',
  video: '我想做短视频自媒体账号，覆盖抖音和小红书平台，需要：账号定位和内容方向确定、人设打造和视觉风格设计、内容选题方法论和素材库搭建、视频拍摄和剪辑工作流（含AI辅助工具）、发布策略和互动运营、粉丝增长方案、0到10万粉的完整路径规划。',
  coding: '我想从零开始学编程并达到就业水平，需要：学习路径规划（HTML/CSS/JavaScript/React/Node.js）、优质学习资源推荐（免费+付费）、每日学习计划和时间安排、实战项目练习方案、作品集搭建指导、简历优化和求职技巧、面试准备（算法+项目+HR）。目标是6个月内达到初级前端工程师水平。',
  brand: '我要为我的品牌做完整的视觉设计，需要：品牌定位和核心价值梳理、竞品视觉分析、品牌名称和Slogan创意、Logo设计（主标+辅标+图标）、品牌色彩体系和字体规范、名片/信封/物料设计、社交媒体视觉模板（5套）、品牌手册制作。'
};

function useScenario(type) {
  const prompt = SCENARIO_PROMPTS[type];
  if (!prompt) return;
  document.getElementById('ideaInput').value = prompt;
  document.getElementById('ideaInput').focus();
  toast('已填入场景模板，可直接点击「AI 拆解」', 'success');
}

// Demo mode: show hardcoded result if no API key
const DEMO_RESULT = {
  id: 'demo-result',
  title: '体验演示：开个网店',
  summary: '一个完整的电商网店从零搭建方案，涵盖选品、建站、推广全流程',
  originalInput: '体验演示',
  createdAt: new Date().toISOString(),
  status: 'active',
  tasks: [
    {
      id: 1, name: '市场调研与选品定位', agent: 'Perplexity',
      taskStatus: 'done', assignedAgent: 'Perplexity',
      description: '分析目标市场规模、竞品情况、选择有利润空间的产品类目',
      prompt_hint: '作为电商选品顾问，请帮我分析[你的产品类目]市场：\n1. 目标用户画像\n2. 主要竞争对手分析\n3. 定价策略建议\n4. 差异化切入点',
      output: '选品报告、竞品分析表、定价方案',
      subtasks: [
        { text: '分析目标用户群体', agent: 'Perplexity', done: true },
        { text: '竞品价格和评价分析', agent: 'Perplexity', done: true },
        { text: '选定2-3个主推产品', agent: '你自己', done: true }
      ]
    },
    {
      id: 2, name: '品牌视觉设计', agent: 'Midjourney',
      taskStatus: 'in_progress', assignedAgent: 'Midjourney',
      description: '设计品牌Logo、主色调、产品主图模板',
      prompt_hint: '设计一个现代简约风格的电商品牌Logo，要求：\n- 行业：[你的行业]\n- 风格：简洁、专业、信任感\n- 颜色：主色+辅助色\n- 交付：矢量格式 + 深色/浅色版本',
      output: 'Logo文件、品牌色板、主图模板',
      subtasks: [
        { text: 'Logo设计初稿', agent: 'Midjourney', done: true },
        { text: '品牌色板确定', agent: 'Claude', done: false },
        { text: '产品主图模板', agent: 'Midjourney', done: false }
      ]
    },
    {
      id: 3, name: '店铺搭建与上架', agent: 'ChatGPT',
      taskStatus: 'pending', assignedAgent: 'ChatGPT',
      description: '注册开店账号，完成店铺装修和首批产品上架',
      prompt_hint: '帮我写一个高转化率的产品详情页文案，产品：[产品名称]\n要求：\n- 痛点引入（前3屏）\n- 产品卖点（中间部分）\n- 信任背书（评价/认证）\n- 行动号召（最后）',
      output: '开店完成、5个产品上架',
      subtasks: [
        { text: '注册店铺账号', agent: '你自己', done: false },
        { text: '店铺首页装修', agent: 'ChatGPT', done: false },
        { text: '产品详情页文案', agent: 'ChatGPT', done: false },
        { text: '首批5款产品上架', agent: '你自己', done: false }
      ]
    }
  ]
};

// Patch decompose to show demo if no API key
const _origDecompose = decompose;
decompose = async function() {
  if (!config.llm?.baseUrl || !config.llm?.apiKey) {
    // Demo mode
    const input = document.getElementById('ideaInput').value.trim();
    if (!input) { toast('请输入你的需求或想法', 'error'); return; }
    toast('体验模式：展示演示结果（未配置API）', 'info');
    const demo = JSON.parse(JSON.stringify(DEMO_RESULT));
    demo.originalInput = input;
    demo.title = input.slice(0, 40) + '（演示）';
    currentResult = demo;
    renderTaskTree(demo);
    document.getElementById('resultArea').style.display = 'block';
    const recs = recommendSkills(demo);
    renderRecommendations(recs);
    return;
  }
  return _origDecompose();
};


// ===== FEATURE 4: Plugin System =====

const PluginRegistry = {
  plugins: [],

  _key: 'tp_plugins_v3',

  load() {
    try {
      const raw = _storageGet(this._key);
      if (raw) this.plugins = JSON.parse(raw);
      else this.initDefaults();
    } catch(e) {
      this.initDefaults();
    }
  },

  save() {
    try {
      _storageSet(this._key, JSON.stringify(this.plugins));
    } catch(e) {}
  },

  initDefaults() {
    this.plugins = [
      { id: 'chatgpt', name: 'ChatGPT', icon: '🤖', type: 'web', url: 'https://chat.openai.com', enabled: true, builtin: true, apiKey: '' },
      { id: 'claude', name: 'Claude', icon: '🧠', type: 'web', url: 'https://claude.ai', enabled: true, builtin: true, apiKey: '' },
      { id: 'perplexity', name: 'Perplexity', icon: '🔍', type: 'web', url: 'https://www.perplexity.ai', enabled: true, builtin: true, apiKey: '' },
      { id: 'cursor', name: 'Cursor', icon: '⚡', type: 'ide', url: '', enabled: true, builtin: true, apiKey: '' },
      { id: 'midjourney', name: 'Midjourney', icon: '🎨', type: 'web', url: 'https://www.midjourney.com/app/', enabled: true, builtin: true, apiKey: '' },
      { id: 'dify', name: 'Dify', icon: '🔧', type: 'api', url: '', enabled: false, builtin: true, apiKey: '' },
      { id: 'coze', name: 'Coze', icon: '🤝', type: 'web', url: 'https://www.coze.com', enabled: true, builtin: true, apiKey: '' }
    ];
    this.save();
  },

  addPlugin(plugin) {
    plugin.id = 'custom-' + Date.now();
    plugin.builtin = false;
    this.plugins.push(plugin);
    this.save();
  },

  removePlugin(id) {
    this.plugins = this.plugins.filter(p => p.id !== id);
    this.save();
  },

  togglePlugin(id) {
    const p = this.plugins.find(p => p.id === id);
    if (p) { p.enabled = !p.enabled; this.save(); }
  },

  updatePlugin(id, fields) {
    const p = this.plugins.find(p => p.id === id);
    if (p) { Object.assign(p, fields); this.save(); }
  }
};

let _currentConfigPluginId = null;

function renderPluginList() {
  const el = document.getElementById('pluginList');
  if (!el) return;
  const TYPE_LABELS = { web: '🌐 网页', api: '🔌 API', ide: '⚡ IDE' };
  el.innerHTML = PluginRegistry.plugins.map(p => `
    <div class="plugin-item ${p.enabled ? '' : 'plugin-disabled'}">
      <span class="plugin-icon">${p.icon || '🔌'}</span>
      <div class="plugin-info">
        <span class="plugin-name">${esc(p.name)}</span>
        <span class="plugin-type">${TYPE_LABELS[p.type] || p.type}</span>
      </div>
      <div class="plugin-item-actions">
        ${p.type === 'api' ? `<button class="secondary-btn small" onclick="showPluginConfigModal('${p.id}')">配置</button>` : ''}
        <label class="toggle-switch">
          <input type="checkbox" ${p.enabled ? 'checked' : ''} onchange="togglePlugin('${p.id}')">
          <span class="toggle-slider"></span>
        </label>
        ${!p.builtin ? `<button class="secondary-btn small del-btn" onclick="removePlugin('${p.id}')">删除</button>` : ''}
      </div>
    </div>`).join('');
}

function togglePlugin(id) {
  PluginRegistry.togglePlugin(id);
  renderPluginList();
}

function removePlugin(id) {
  PluginRegistry.removePlugin(id);
  renderPluginList();
}

function showPluginConfigModal(pluginId) {
  _currentConfigPluginId = pluginId;
  const p = PluginRegistry.plugins.find(pl => pl.id === pluginId);
  if (!p) return;
  document.getElementById('pluginConfigTitle').textContent = `配置 ${p.name}`;
  document.getElementById('pluginConfigFields').innerHTML = `
    <div class="form-group"><label>API 端点 URL</label>
      <input type="text" id="pluginCfgUrl" class="form-input" value="${esc(p.url||'')}" placeholder="https://api.example.com/...">
    </div>
    <div class="form-group"><label>API Key</label>
      <input type="password" id="pluginCfgApiKey" class="form-input" value="${esc(p.apiKey||'')}" placeholder="Bearer token...">
    </div>`;
  document.getElementById('pluginConfigModal').style.display = 'flex';
}

function hidePluginConfigModal() {
  document.getElementById('pluginConfigModal').style.display = 'none';
  _currentConfigPluginId = null;
}

function savePluginConfig() {
  if (!_currentConfigPluginId) return;
  const url = document.getElementById('pluginCfgUrl').value.trim();
  const apiKey = document.getElementById('pluginCfgApiKey').value.trim();
  PluginRegistry.updatePlugin(_currentConfigPluginId, { url, apiKey });
  hidePluginConfigModal();
  toast('插件配置已保存', 'success');
  renderPluginList();
}

function showAddPluginModal() {
  document.getElementById('addPluginModal').style.display = 'flex';
  document.getElementById('newPluginType').onchange = function() {
    document.getElementById('newPluginApiKeyGroup').style.display = this.value === 'api' ? 'block' : 'none';
  };
}

function hideAddPluginModal() {
  document.getElementById('addPluginModal').style.display = 'none';
}

function addCustomPlugin() {
  const name = document.getElementById('newPluginName').value.trim();
  const icon = document.getElementById('newPluginIcon').value.trim() || '🔌';
  const type = document.getElementById('newPluginType').value;
  const url = document.getElementById('newPluginUrl').value.trim();
  const apiKey = document.getElementById('newPluginApiKey') ? document.getElementById('newPluginApiKey').value.trim() : '';

  if (!name) { toast('请输入插件名称', 'error'); return; }
  if (!url) { toast('请输入 URL', 'error'); return; }

  PluginRegistry.addPlugin({ name, icon, type, url, apiKey, enabled: true });
  renderPluginList();
  hideAddPluginModal();
  toast(`已添加插件 ${name}`, 'success');
}

async function dispatchViaPlugin(plugin, task) {
  const prompt = buildTaskPrompt(task, currentResult ? currentResult.title : '');

  if (plugin.type === 'web') {
    navigator.clipboard.writeText(prompt).then(() => {
      window.open(plugin.url, '_blank');
      toast(`Prompt 已复制，正在打开 ${plugin.name}...`, 'success');
    });
  } else if (plugin.type === 'ide') {
    navigator.clipboard.writeText(prompt).then(() => {
      toast(`已复制 ${plugin.name} 格式的 Prompt`, 'success');
    });
  } else if (plugin.type === 'api') {
    if (!plugin.url) { toast('请先配置 API 端点', 'error'); return; }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (plugin.apiKey) headers['Authorization'] = `Bearer ${plugin.apiKey}`;
      const resp = await fetch(plugin.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ task: task.name, description: task.description, prompt })
      });
      if (resp.ok) {
        toast(`已发送到 ${plugin.name}`, 'success');
      } else {
        toast(`${plugin.name} 返回错误: ${resp.status}`, 'error');
      }
    } catch(e) {
      toast(`发送失败: ${e.message}`, 'error');
    }
  }
}


// ===== CSS: Easy Mode Hiding Rules (applied via body.easy-mode) =====
// These are in style.css, but we also load them here for reference

// ===== FEATURE 5: TEAM MODE =====

// 5d: Data Model
_store.tp_team = {
  enabled: false,
  members: [
    { id: 'me',       name: '我',   role: 'pm',     color: '#4f98a3', initials: '我' },
    { id: 'zhangwei', name: '张伟', role: 'dev',    color: '#6c5ce7', initials: '张' },
    { id: 'lina',     name: '李娜', role: 'design', color: '#e17055', initials: '李' },
    { id: 'wangfang', name: '王芳', role: 'ops',    color: '#00b894', initials: '王' }
  ],
  activities: [
    { memberId: 'me',       action: '创建了项目『跨境电商独立站』',     time: 2,  unit: '分钟前' },
    { memberId: 'zhangwei', action: '开始了任务『技术选型』',             time: 5,  unit: '分钟前' },
    { memberId: 'lina',     action: '完成了任务『品牌VI设计』',           time: 1,  unit: '小时前' },
    { memberId: 'wangfang', action: '将『社媒运营方案』标记为待验收', time: 2,  unit: '小时前' }
  ]
};

const ROLE_LABELS = { pm: '项目经理', dev: '开发工程师', design: 'UI设计师', ops: '内容运营' };

// Get team data from store
function getTeamData() { return _store.tp_team; }

// 5e: Team Mode Toggle
function setTeamMode(enabled) {
  _store.tp_team.enabled = enabled;
  _storageSet('tp_team_enabled', enabled ? '1' : '0');
  const navBtn = document.getElementById('teamNavBtn');
  if (navBtn) navBtn.style.display = enabled ? '' : 'none';
  // If disabling and currently on team view, go back to composer
  if (!enabled) {
    const teamView = document.getElementById('view-team');
    if (teamView && teamView.classList.contains('active')) {
      switchView('composer');
    }
  }
  toast(enabled ? '团队模式已开启' : '团队模式已关闭', 'info');
}

// Build assignee avatar HTML
function memberAvatar(member, size) {
  const s = size || 22;
  return `<span class="member-avatar" style="background:${member.color};width:${s}px;height:${s}px;font-size:${Math.round(s*0.45)}px" title="${esc(member.name)}">${esc(member.initials)}</span>`;
}

// 5b: Render Team View
function renderTeamView() {
  const team = getTeamData();
  const allKanbanTasks = [];
  savedTasks.forEach(proj => {
    (proj.tasks || []).forEach(t => allKanbanTasks.push({ task: t, project: proj }));
  });

  const total = allKanbanTasks.length;
  const inProgress = allKanbanTasks.filter(x => x.task.taskStatus === 'in_progress').length;
  const done = allKanbanTasks.filter(x => x.task.taskStatus === 'done').length;
  const rate = total > 0 ? Math.round(done / total * 100) : 0;

  // Stats bar
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('teamStatTotal', total);
  set('teamStatInProgress', inProgress);
  set('teamStatDone', done);
  set('teamStatRate', rate + '%');
  set('teamRingLabel', rate + '%');

  // Progress ring (circumference = 2πr = 2π×26 ≈ 163.4)
  const ringFill = document.getElementById('teamRingFill');
  if (ringFill) {
    const offset = 163.4 - (163.4 * rate / 100);
    ringFill.style.strokeDashoffset = offset;
  }

  // Members list
  const membersList = document.getElementById('teamMembersList');
  if (membersList) {
    membersList.innerHTML = '';
    // Per-member task count (distribute tasks by index for demo)
    team.members.forEach((m, idx) => {
      const assigned = allKanbanTasks.filter((_, i) => i % team.members.length === idx);
      const memberDone = assigned.filter(x => x.task.taskStatus === 'done').length;
      const card = document.createElement('div');
      card.className = 'team-member-card';
      card.innerHTML = `
        ${memberAvatar(m, 36)}
        <div class="team-member-info">
          <span class="team-member-name">${esc(m.name)}</span>
          <span class="team-member-role">${esc(ROLE_LABELS[m.role] || m.role)}</span>
        </div>
        <div class="team-member-meta">
          <span class="team-member-tasks">${assigned.length} 任务</span>
        </div>`;
      membersList.appendChild(card);
    });
  }

  // Workload list
  const workloadList = document.getElementById('teamWorkloadList');
  if (workloadList) {
    workloadList.innerHTML = '';
    team.members.forEach((m, idx) => {
      const assigned = allKanbanTasks.filter((_, i) => i % team.members.length === idx);
      const memberDone = assigned.filter(x => x.task.taskStatus === 'done').length;
      const pct = assigned.length > 0 ? Math.round(memberDone / assigned.length * 100) : 0;
      const item = document.createElement('div');
      item.className = 'team-workload-item';
      item.innerHTML = `
        ${memberAvatar(m, 24)}
        <div class="team-workload-body">
          <div class="team-workload-header">
            <span class="team-workload-name">${esc(m.name)}</span>
            <span class="team-workload-stat">${memberDone}/${assigned.length} (${pct}%)</span>
          </div>
          <div class="team-workload-track"><div class="team-workload-fill" style="width:${pct}%;background:${m.color}"></div></div>
        </div>`;
      workloadList.appendChild(item);
    });
  }

  // Activity feed
  const feed = document.getElementById('teamActivityFeed');
  if (feed) {
    feed.innerHTML = '';
    team.activities.forEach(act => {
      const m = team.members.find(x => x.id === act.memberId);
      if (!m) return;
      const item = document.createElement('div');
      item.className = 'team-activity-item';
      item.innerHTML = `
        ${memberAvatar(m, 28)}
        <div class="team-activity-body">
          <span class="team-activity-text"><strong>${esc(m.name)}</strong> ${esc(act.action)}</span>
          <span class="team-activity-time">${act.time}${esc(act.unit)}</span>
        </div>`;
      feed.appendChild(item);
    });
  }
}

// Invite Modal
function showInviteModal() {
  document.getElementById('inviteModal').style.display = 'flex';
}
function hideInviteModal() {
  document.getElementById('inviteModal').style.display = 'none';
}
function copyInviteLink() {
  const link = document.getElementById('inviteLinkCode').textContent;
  navigator.clipboard.writeText(link).then(() => {
    toast('邀请链接已复制', 'success');
  });
}

// 5c: Kanban card assignee enhancement — patch renderKanban to add avatars
const _origRenderKanban = renderKanban;
renderKanban = function() {
  _origRenderKanban();
  // After rendering, add member filter row if team mode is on
  const kanbanHeader = document.querySelector('#view-tasks .kanban-header');
  let filterRow = document.getElementById('teamMemberFilterRow');
  if (_store.tp_team.enabled) {
    if (!filterRow) {
      filterRow = document.createElement('div');
      filterRow.id = 'teamMemberFilterRow';
      filterRow.className = 'team-member-filter-row';
      if (kanbanHeader) kanbanHeader.appendChild(filterRow);
    }
    const team = getTeamData();
    filterRow.innerHTML = '<span class="filter-row-label">分配给：</span>';
    const allBtn = document.createElement('button');
    allBtn.className = 'filter-chip active';
    allBtn.textContent = '全部';
    allBtn.setAttribute('data-member', 'all');
    allBtn.onclick = () => filterKanbanByMember(allBtn, 'all');
    filterRow.appendChild(allBtn);
    team.members.forEach(m => {
      const btn = document.createElement('button');
      btn.className = 'filter-chip member-chip';
      btn.innerHTML = `${memberAvatar(m, 16)} ${esc(m.name)}`;
      btn.setAttribute('data-member', m.id);
      btn.onclick = () => filterKanbanByMember(btn, m.id);
      filterRow.appendChild(btn);
    });
    // Add assignee dropdown to each card
    document.querySelectorAll('.kanban-card').forEach((card, idx) => {
      if (card.querySelector('.kanban-assignee-wrap')) return;
      const team2 = getTeamData();
      const wrap = document.createElement('div');
      wrap.className = 'kanban-assignee-wrap';
      const memberIdx = idx % team2.members.length;
      const assignedMember = team2.members[memberIdx];
      const sel = document.createElement('select');
      sel.className = 'kanban-assignee-select';
      sel.title = '分配给';
      team2.members.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        if (m.id === assignedMember.id) opt.selected = true;
        sel.appendChild(opt);
      });
      const avatar = document.createElement('span');
      avatar.className = 'kanban-assignee-avatar';
      avatar.innerHTML = memberAvatar(assignedMember, 20);
      sel.addEventListener('change', () => {
        const newM = team2.members.find(m => m.id === sel.value);
        if (newM) avatar.innerHTML = memberAvatar(newM, 20);
      });
      wrap.appendChild(avatar);
      wrap.appendChild(sel);
      const actions = card.querySelector('.kanban-card-actions');
      if (actions) actions.prepend(wrap);
    });
  } else {
    if (filterRow) filterRow.remove();
  }
};

function filterKanbanByMember(btn, memberId) {
  document.querySelectorAll('#teamMemberFilterRow .filter-chip').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // simple visibility filter
  document.querySelectorAll('.kanban-card').forEach((card, idx) => {
    if (memberId === 'all') { card.style.opacity = '1'; return; }
    const team = getTeamData();
    const sel = card.querySelector('.kanban-assignee-select');
    const assigned = sel ? sel.value : team.members[idx % team.members.length].id;
    card.style.opacity = assigned === memberId ? '1' : '0.25';
  });
}

// Patch switchView to render team view when switching to it
const _origSwitchViewTeam = switchView;
switchView = function(view) {
  _origSwitchViewTeam(view);
  if (view === 'team') renderTeamView();
};

// ===== Init new features on DOM ready =====
document.addEventListener('DOMContentLoaded', () => {
  // Init plugin registry
  PluginRegistry.load();
  setTimeout(() => {
    renderPluginList();
    renderKanban();
    // Restore easy mode
    const saved = _storageGet('tp_easy_mode');
    if (saved === '1') {
      isEasyMode = false; // will be toggled
      toggleEasyMode();
    }
    // Restore team mode
    const teamEnabled = _storageGet('tp_team_enabled') === '1';
    _store.tp_team.enabled = teamEnabled;
    const toggle = document.getElementById('teamModeToggle');
    if (toggle) toggle.checked = teamEnabled;
    const navBtn = document.getElementById('teamNavBtn');
    if (navBtn) navBtn.style.display = teamEnabled ? '' : 'none';
  }, 600);
});
