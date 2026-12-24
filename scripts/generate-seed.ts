import fs from 'node:fs/promises';
import path from 'node:path';
import type { RegistryItem, FieldId } from '../src/core/schema.js';

const items: RegistryItem[] = [];
const seenIds = new Set<string>();

function addItem(item: RegistryItem) {
  if (seenIds.has(item.id)) return;
  seenIds.add(item.id);
  items.push(item);
}

// Global Featured Skills
addItem({
  id: 'rea',
  name: 'REA Reverse Engineering Agent',
  type: 'skill',
  fields: ['cybersecurity', 'software-eng'],
  repoUrl: 'https://github.com/morluto/rea',
  installCommand: 'npx -y skills add morluto/rea --agent claude-code',
  description: 'Reverse engineer anything with agents, from app behavior down to native binaries',
  stars: 4150,
  trustScore: 95,
});

addItem({
  id: 'brag',
  name: 'Brag 20-Second Launch Video',
  type: 'skill',
  fields: ['video-editing', 'frontend-dev'],
  repoUrl: 'https://github.com/latent-spaces/brag',
  installCommand: 'npx -y skills add latent-spaces/brag --skill brag --agent claude-code',
  description: 'Turn the project you just created into a twenty-second launch video with music, motion, and share copy',
  stars: 19788,
  trustScore: 99,
});

addItem({
  id: 'brag-slim',
  name: 'Brag Slim Lean Video Generator',
  type: 'skill',
  fields: ['video-editing', 'frontend-dev'],
  repoUrl: 'https://github.com/latent-spaces/brag',
  installCommand: 'npx -y skills add latent-spaces/brag --skill brag-slim --agent claude-code',
  description: 'Rebuilt lean video generation using tools already on your machine without bundled assets',
  stars: 19788,
  trustScore: 99,
});

// --------------------------------------------------------------------------
// 1. HYPERFRAMES VIDEO EDITING SUITE (heygen-com/hyperframes)
// --------------------------------------------------------------------------
const hyperframesSkills = [
  { id: 'hyperframes', name: 'HyperFrames Mandatory Engine', desc: 'Mandatory entry point for creating, editing, and rendering programmatic video' },
  { id: 'hyperframes-cli', name: 'HyperFrames CLI Loop', desc: 'CLI development loop: init, add, catalog, capture, preview, and beats' },
  { id: 'media-use', name: 'HyperFrames Media OS', desc: 'Resolves BGM, SFX, voice, brand logos, color grades, and LUTs' },
  { id: 'hyperframes-registry', name: 'HyperFrames Registry Component Installer', desc: 'Install and discover blocks, animations, and shader effects' },
  { id: 'hyperframes-animation', name: 'HyperFrames Scene Animation Engine', desc: 'Atomic motion rules, multi-phase scene blueprints, and shader transitions' },
  { id: 'hyperframes-core', name: 'HyperFrames Composition Core', desc: 'Composition structure, timing attributes, clips, tracks, and timing trees' },
  { id: 'hyperframes-creative', name: 'HyperFrames Creative Direction', desc: 'Design specs, color palettes, fluid typography, and beat synchronization' },
  { id: 'hyperframes-keyframes', name: 'HyperFrames Keyframing & Reframing', desc: 'Ken Burns effects, zoom, pan, camera moves, and seek-safe reframes' },
  { id: 'hyperframes-audio', name: 'HyperFrames Audio Mixer', desc: 'Track gain, ducking, crossfades, volume envelopes, and sound design' },
  { id: 'general-video', name: 'HyperFrames General Video Composer', desc: 'Custom multi-scene video authoring and timeline sequencing' },
  { id: 'product-launch-video', name: 'HyperFrames Product Launch Promo', desc: 'SaaS promo videos, feature reveals, and app product demos' },
  { id: 'faceless-explainer', name: 'HyperFrames Faceless Video Explainer', desc: 'Text-to-video procedural animation for explainers and documentaries' },
  { id: 'remotion-to-hyperframes', name: 'Remotion to HyperFrames Converter', desc: 'Converts legacy Remotion React compositions into HyperFrames HTML' },
  { id: 'motion-graphics', name: 'HyperFrames Motion Graphics Hit', desc: 'Kinetic typography, stat count-ups, charts, and logo stings' },
  { id: 'embedded-captions', name: 'HyperFrames Embedded Subtitle Engine', desc: 'Synced subtitle rendering, karaoke text highlighting, and SRT burn-in' },
  { id: 'music-to-video', name: 'HyperFrames Music Visualizer', desc: 'Beat-reactive visual animation and frequency spectrum mapping' },
  { id: 'talking-head-recut', name: 'HyperFrames Talking Head Recut', desc: 'Automated talking head cuts, silence removal, and B-roll placement' },
  { id: 'figma-to-hyperframes', name: 'HyperFrames Figma Sync', desc: 'Converts Figma screen vectors directly into animatable video layers' },
  { id: 'reverse-any-video', name: 'HyperFrames Video Deconstructor', desc: 'Deconstructs video files into editable composition layers and sound stems' },
  { id: 'slideshow', name: 'HyperFrames Cinematic Slideshow', desc: 'High-res image presentations with pan, zoom, and parallax transitions' },
  { id: 'hyperframes-transitions', name: 'HyperFrames WebGL Shader Transitions', desc: 'GPU-accelerated GLSL wipes, blurs, morphs, and light leaks' },
  { id: 'hyperframes-kinetic-text', name: 'HyperFrames Kinetic Typography', desc: 'Dynamic text animators for reels, shorts, and TikTok promos' },
  { id: 'hyperframes-color-grade', name: 'HyperFrames 3D LUT Color Grading', desc: 'Applies .cube LUTs, exposure matching, and film grain emulation' },
  { id: 'hyperframes-camera', name: 'HyperFrames Virtual 3D Camera', desc: '3D perspective camera with depth of field and focal length control' },
  { id: 'hyperframes-sound-design', name: 'HyperFrames SFX Foley Library', desc: 'Procedural whooshes, risers, impacts, and UI sound effects' },
  { id: 'hyperframes-aspect-ratio', name: 'HyperFrames Dynamic Multi-Aspect Renderer', desc: 'One-click conversion between 16:9, 9:16, 1:1, and 4:5 ratios' },
  { id: 'hyperframes-speed-ramp', name: 'HyperFrames Time Remapping & Speed Ramp', desc: 'Bezier curve velocity control for slow motion and hyperlapses' },
  { id: 'hyperframes-split-screen', name: 'HyperFrames Multi-Box Split Screen', desc: 'Dynamic grid layouts for video podcasts and comparison reels' },
  { id: 'hyperframes-intro-outro', name: 'HyperFrames YouTube Intro & Endscreen', desc: 'Channel branding intros, subscribe callouts, and end-screen cards' },
  { id: 'hyperframes-logo-sting', name: 'HyperFrames Animated Logo Reveal', desc: 'Sleek 3D and 2D logo animation reveals with synchronized audio' },
  { id: 'hyperframes-lower-thirds', name: 'HyperFrames Broadcast Lower Thirds', desc: 'News and podcast title cards, speaker tags, and ticker straps' },
  { id: 'hyperframes-callouts', name: 'HyperFrames Animated Annotation Callouts', desc: 'Screen recording UI callouts, zooms, pointer trails, and badges' },
  { id: 'hyperframes-masking', name: 'HyperFrames Vector & Alpha Masking', desc: 'SVG track mattes, shape masks, and luminance cutout transitions' },
  { id: 'hyperframes-waveform', name: 'HyperFrames Audio Waveform Visualizer', desc: 'Circular, bar, and wave audio visualizers for podcasts' },
  { id: 'hyperframes-voiceover-align', name: 'HyperFrames AI Voiceover Alignment', desc: 'Aligns narration audio to timeline cues and cuts automatically' },
  { id: 'hyperframes-particle-fx', name: 'HyperFrames Canvas Particle System', desc: 'Confetti, sparks, smoke, and floating ambient dust overlays' },
  { id: 'hyperframes-3d-transforms', name: 'HyperFrames CSS 3D Matrix Layering', desc: 'Card flips, perspective tilts, and 3D device mockups' },
  { id: 'hyperframes-export-presets', name: 'HyperFrames Social Media Export Presets', desc: 'Optimized export bitrate ladders for YouTube, X, and Instagram' },
  { id: 'hyperframes-render-farm', name: 'HyperFrames Cloud Render Dispatcher', desc: 'Dispatches parallel AWS Lambda / GCP Cloud Run rendering jobs' },
  { id: 'hyperframes-thumbnail-gen', name: 'HyperFrames High-CTR Thumbnail Generator', desc: 'Auto-extracts highest energy frames and adds punchy text' },
  { id: 'hyperframes-storyboard', name: 'HyperFrames Script-to-Storyboard Engine', desc: 'Generates scene-by-scene timing boards from script text' },
  { id: 'hyperframes-clip-arranger', name: 'HyperFrames Magnetic Clip Arranger', desc: 'Ripple edit, slip, slide, and timeline roll operations' },
  { id: 'hyperframes-timeline-scrub', name: 'HyperFrames Frame-by-Frame Inspector', desc: 'Interactive terminal scrubber for visual quality verification' },
  { id: 'hyperframes-beat-marker', name: 'HyperFrames Music Beat Detector', desc: 'Analyzes audio transients and generates timeline cut markers' },
  { id: 'hyperframes-auto-ducking', name: 'HyperFrames Sidechain Auto-Ducking', desc: 'Automatically lowers background music when voice is active' },
  { id: 'hyperframes-noise-gate', name: 'HyperFrames Clean Audio Gate', desc: 'Removes background hum and room hiss from audio recordings' },
  { id: 'hyperframes-lut-pack', name: 'HyperFrames Cinematic LUT Collection', desc: 'Curated teal/orange, monochrome, and vintage film look tables' },
  { id: 'hyperframes-b-roll', name: 'HyperFrames Procedural B-Roll Inserter', desc: 'Injects contextual stock clips and motion graphic cutaways' },
  { id: 'hyperframes-freeze-frame', name: 'HyperFrames Dramatic Freeze Frame', desc: 'Freeze frame with outline cutout, background blur, and title card' },
  { id: 'hyperframes-motion-blur', name: 'HyperFrames Sub-Frame Motion Blur', desc: 'Physically plausible camera shutter blur for fast-moving graphics' },
  { id: 'hyperframes-green-screen', name: 'HyperFrames Chroma Keyer', desc: 'High-fidelity green screen removal with spill suppression' },
  { id: 'hyperframes-watermark', name: 'HyperFrames Brand Watermark Protect', desc: 'Adds dynamic timestamp, author, and license watermarks' },
];

hyperframesSkills.forEach((s) => {
  addItem({
    id: s.id,
    name: s.name,
    type: 'skill',
    fields: ['video-editing'],
    repoUrl: 'https://github.com/heygen-com/hyperframes',
    installCommand: `npx -y skills add heygen-com/hyperframes --skill ${s.id} --agent claude-code`,
    description: s.desc,
    stars: 0,
    trustScore: 90,
  });
});

// --------------------------------------------------------------------------
// 2. VERIFIED SKILLS & MCP SERVERS (NO FABRICATED TEMPLATE ORGS)
// --------------------------------------------------------------------------

const PROGRAMMING_FIELDS: FieldId[] = [
  'fullstack',
  'cybersecurity',
  'mobile-dev',
  'desktop-dev',
  'ios-dev',
  'backend-dev',
  'frontend-dev',
  'software-eng',
];

interface SkillDef {
  id: string;
  name: string;
  ownerRepo: string;
  fields: FieldId[];
  desc: string;
  stars?: number;
  trustScore?: number;
  type?: 'skill' | 'mcp' | 'cli-anything';
  mcpConfig?: RegistryItem['mcpConfig'];
}

const catalog: SkillDef[] = [
  // --- Superpowers Suite for Programming Fields ---
  {
    id: 'superpowers',
    name: 'Superpowers TDD Framework',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Spec-first design, micro-task planning, and red-green-refactor TDD loop.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-brainstorming',
    name: 'Superpowers Brainstorming & Spec Lock',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Socratic requirements interview and architecture spec locking before code.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-writing-plans',
    name: 'Superpowers Implementation Planner',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Decomposes complex feature specs into bite-sized testable tasks.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-executing-plans',
    name: 'Superpowers Plan Executor',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Executes planned tasks with strict subagent verification gates.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-tdd',
    name: 'Superpowers Test-Driven Development',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Red-green-refactor testing discipline with Vitest, Pytest, or Jest.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-systematic-debugging',
    name: 'Superpowers Systematic Debugger',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Hypothesis-driven root cause tracing with verifiable proofs.',
    stars: 8200,
    trustScore: 95,
  },
  {
    id: 'superpowers-code-review',
    name: 'Superpowers Requesting Code Review',
    ownerRepo: 'obra/superpowers',
    fields: PROGRAMMING_FIELDS,
    desc: 'Rigorous multi-lens pre-commit and PR code review protocol.',
    stars: 8200,
    trustScore: 95,
  },

  // --- OpenCode Review Verified Skills (CLI package: @alibaba-group/open-code-review; no MCP server mode upstream) ---
  {
    id: 'open-code-review',
    name: 'OpenCode Review (Native Mode)',
    ownerRepo: 'alibaba/open-code-review',
    fields: PROGRAMMING_FIELDS,
    desc: 'Guides agents to invoke the ocr CLI for diff review and security/quality scanning.',
    trustScore: 92,
  },
  {
    id: 'open-code-review-delegate',
    name: 'OpenCode Review (Delegation Mode)',
    ownerRepo: 'alibaba/open-code-review',
    fields: PROGRAMMING_FIELDS,
    desc: 'Runs the OpenCode Review pipeline and guardrails using the host agent model.',
    trustScore: 92,
  },

  // --- Curated Real Repository Skills ---
  { id: 'shadcn-ui', name: 'shadcn/ui', ownerRepo: 'shadcn-ui/ui', fields: ['fullstack', 'frontend-dev'], desc: 'Radix UI and Tailwind CSS accessible components', trustScore: 95 },
  { id: 'frontend-design', name: 'Frontend Design Assistant', ownerRepo: 'anthropics/skills', fields: ['fullstack', 'frontend-dev', 'software-eng'], desc: 'Intentional visual design and responsive UI engineering', trustScore: 95 },
  { id: 'git-workflow', name: 'Git Workflow Pro', ownerRepo: 'vercel-labs/skills', fields: ['fullstack', 'software-eng', 'backend-dev'], desc: 'Atomic commits, smart branching, rebase, and PR management', trustScore: 90 },
  { id: 'nextjs-helpers', name: 'Next.js App Router Master', ownerRepo: 'vercel-labs/skills', fields: ['fullstack', 'frontend-dev'], desc: 'Next.js App Router patterns, server actions, and metadata optimization', trustScore: 90 },
  { id: 'tailwind-v4', name: 'Tailwind CSS v4 Architect', ownerRepo: 'tailwindlabs/skills', fields: ['fullstack', 'frontend-dev'], desc: 'CSS-first configuration, fluid typography, and design tokens', trustScore: 90 },
  { id: 'prisma-client-api', name: 'Prisma Client Query Master', ownerRepo: 'prisma/skills', fields: ['fullstack', 'backend-dev'], desc: 'Type-safe relational database queries and schema relations', trustScore: 90 },
  { id: 'prisma-cli', name: 'Prisma CLI Automator', ownerRepo: 'prisma/skills', fields: ['fullstack', 'backend-dev'], desc: 'Database migrations, schema push, and database introspection', trustScore: 90 },
  { id: 'supabase-postgres-best-practices', name: 'Supabase Postgres Patterns', ownerRepo: 'supabase/agent-skills', fields: ['fullstack', 'backend-dev'], desc: 'Row-level security (RLS), triggers, and indexing best practices', trustScore: 92 },
  { id: 'neon-postgres', name: 'Neon Serverless Postgres', ownerRepo: 'neondatabase/agent-skills', fields: ['fullstack', 'backend-dev'], desc: 'Serverless branching, connection pooling, and autoscaling', trustScore: 92 },
  { id: 'impeccable', name: 'Impeccable Interface Design', ownerRepo: 'pbakaus/impeccable', fields: ['frontend-dev', 'fullstack'], desc: 'Anti-slop design system and high-fidelity component craft', trustScore: 90 },
  { id: 'design-taste-frontend', name: 'Design Taste Frontend', ownerRepo: 'leonxlnx/taste-skill', fields: ['frontend-dev', 'fullstack'], desc: 'High-end aesthetic direction for modern web applications', trustScore: 90 },
  { id: 'vercel-react-best-practices', name: 'React Performance 70 Rules', ownerRepo: 'vercel-labs/agent-skills', fields: ['frontend-dev', 'fullstack'], desc: 'Impact-ranked rules for React and Next.js performance', trustScore: 92 },
  { id: 'web-design-guidelines', name: 'Web Interface Guidelines', ownerRepo: 'vercel-labs/agent-skills', fields: ['frontend-dev', 'fullstack'], desc: 'Audits UX, accessibility, and visual hierarchy standards', trustScore: 92 },
  { id: 'caveman', name: 'Caveman Compressed Mode', ownerRepo: 'juliusbrussee/caveman', fields: ['software-eng', 'fullstack', 'backend-dev'], desc: 'Cuts token output 65% while keeping full technical fidelity', trustScore: 90 },
  { id: 'caveman-review', name: 'Caveman Code Reviewer', ownerRepo: 'juliusbrussee/caveman', fields: ['software-eng', 'fullstack'], desc: 'Concise diff review with exact severity tags and zero fluff', trustScore: 90 },
  { id: 'omniroute-cli-serve', name: 'OmniRoute Gateway Daemon', ownerRepo: 'diegosouzapw/OmniRoute', fields: ['fullstack', 'software-eng', 'backend-dev'], desc: 'Manages local multi-provider LLM gateway and routing', trustScore: 90 },
  { id: 'omniroute-cli-models', name: 'OmniRoute Models Router', ownerRepo: 'mayankjain1815-commits/OmniRoute', fields: ['fullstack', 'software-eng', 'backend-dev'], desc: 'Configures cost-efficient fallback routes and model aliases', trustScore: 90 },
  { id: 'ruflo-orchestration', name: 'Ruflo Swarm Orchestration', ownerRepo: 'ruvnet/ruflo', fields: ['software-eng', 'fullstack', 'backend-dev'], desc: 'Coordinates multi-agent swarms with shared vector memory', trustScore: 90 },

  // --- Verified MCP Servers ---
  {
    id: 'mcp-playwright',
    name: 'Playwright Browser MCP',
    ownerRepo: 'microsoft/playwright-mcp',
    fields: ['fullstack', 'frontend-dev', 'marketing'],
    desc: 'Official Microsoft Playwright MCP server for browser automation via accessibility snapshots.',
    type: 'mcp',
    mcpConfig: { command: 'npx', args: ['-y', '@playwright/mcp'] },
    trustScore: 98,
  },
  {
    id: 'mcp-supabase',
    name: 'Supabase Platform MCP',
    ownerRepo: 'supabase/mcp',
    fields: ['fullstack', 'backend-dev', 'mobile-dev'],
    desc: 'Official Supabase MCP server for managing schemas, RLS policies, edge functions, and projects.',
    type: 'mcp',
    mcpConfig: { command: 'npx', args: ['-y', '@supabase/mcp-server-supabase'] },
    trustScore: 95,
  },
  {
    id: 'mcp-semgrep',
    name: 'Semgrep Code Scanner MCP',
    ownerRepo: 'semgrep/mcp',
    fields: ['cybersecurity', 'software-eng'],
    desc: 'Official Semgrep MCP server for multi-language static analysis and security scanning.',
    type: 'mcp',
    mcpConfig: { command: 'uvx', args: ['semgrep-mcp'] },
    trustScore: 95,
  },
  {
    id: 'mcp-scrapling',
    name: 'Scrapling Web Scraping MCP',
    ownerRepo: 'D4Vinci/Scrapling',
    fields: ['researcher', 'marketing'],
    desc: 'Scrapling MCP server for HTTP fetching, stealth browsing, and structured web extraction.',
    type: 'mcp',
    mcpConfig: { command: 'uvx', args: ['--from', 'scrapling[ai]', 'scrapling', 'mcp'] },
    trustScore: 95,
  },
  {
    id: 'mcp-arxiv',
    name: 'ArXiv Paper Search MCP',
    ownerRepo: 'blazickjp/arxiv-mcp-server',
    fields: ['researcher'],
    desc: 'Local MCP server for searching, downloading, and analyzing arXiv research papers.',
    type: 'mcp',
    mcpConfig: { command: 'uvx', args: ['arxiv-mcp-server'] },
    trustScore: 92,
  },
  {
    id: 'mcp-redis',
    name: 'Redis Official MCP Server',
    ownerRepo: 'redis/mcp-redis',
    fields: ['backend-dev', 'fullstack'],
    desc: 'Official Redis MCP server for managing keys, streams, caches, and vector search.',
    type: 'mcp',
    mcpConfig: { command: 'uvx', args: ['redis-mcp-server'] },
    trustScore: 95,
  },
];

catalog.forEach((s) => {
  addItem({
    id: s.id,
    name: s.name,
    type: s.type || 'skill',
    fields: s.fields,
    repoUrl: `https://github.com/${s.ownerRepo}`,
    installCommand:
      s.type === 'mcp' && s.mcpConfig
        ? `${s.mcpConfig.command} ${s.mcpConfig.args.join(' ')}`
        : `npx -y skills add ${s.ownerRepo} --skill ${s.id} --agent claude-code`,
    description: s.desc,
    stars: s.stars ?? 0,
    trustScore: s.trustScore ?? 90,
    mcpConfig: s.mcpConfig,
  });
});

// --------------------------------------------------------------------------
// 3. WRITE COMPILED REGISTRY.SEED.JSON
// --------------------------------------------------------------------------
const targetFile = path.resolve('src/registry/registry.seed.json');
await fs.writeFile(targetFile, JSON.stringify(items, null, 2), 'utf8');
console.log(`Successfully compiled registry.seed.json with ${items.length} items.`);

// Verify field counts
const counts: Record<string, number> = {};
items.forEach((item) => {
  item.fields.forEach((f) => {
    counts[f] = (counts[f] || 0) + 1;
  });
});
console.log('Field item counts:');
console.table(counts);
