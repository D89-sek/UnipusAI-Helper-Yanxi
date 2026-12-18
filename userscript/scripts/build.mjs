import { rolldown } from 'rolldown';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..');
const distDir = path.join(repoRoot, 'dist');
const outFile = path.join(distDir, 'unipus-ai-helper.user.js');
const readableOutFile = path.join(distDir, 'unipus-ai-helper.readable.user.js');

const pkg = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));

const appVersion = pkg.version;
const REPO_URL = 'https://github.com/D89-sek/UnipusAI-Helper-Yanxi';

function buildBanner({ includeExternalUpdateUrls }) {
  const updateUrlLines = includeExternalUpdateUrls
    ? [
        `// @downloadURL  ${REPO_URL}/releases/latest/download/unipus-ai-helper.user.js`,
        `// @updateURL    ${REPO_URL}/releases/latest/download/unipus-ai-helper.user.js`,
      ]
    : [];

  return (
    [
      '// ==UserScript==',
      '// @name         UnipusAI-Helper 言溪学习辅助版',
      '// @namespace    https://github.com/D89-sek/UnipusAI-Helper-Yanxi',
      `// @version      ${appVersion}`,
      '// @description  U 校园学习辅助工具（非官方言溪版）：用于任务管理、学习时长规划、答案核对与复习；题库型题言溪未命中时将同一题并入原 LLM 兜底，口语/听力/视频保留原 STT、TTS 与 LLM 配置。本项目不是刷题或考试作弊工具。',
      '// @author       YSJohnson (upstream)',
      '// @author       D89-sek (Yanxi fork)',
      '// @license      AGPL-3.0-or-later',
      `// @homepageURL  ${REPO_URL}`,
      `// @supportURL   ${REPO_URL}/issues`,
      ...updateUrlLines,
      '// @match        https://ucloud.unipus.cn/*',
      '// @match        https://ucontent.unipus.cn/*',
      '// @match        https://uai.unipus.cn/*',
      '// @match        https://ipub.unipus.cn/*',
      '// @match        https://ipublish.unipus.cn/*',
      '// @match        https://*.unipus.cn/*',
      '// @run-at       document-start',
      '// @grant        GM_xmlhttpRequest',
      '// @grant        GM_getValue',
      '// @grant        GM_setValue',
      '// @grant        GM_deleteValue',
      '// @grant        GM_listValues',
      '// @grant        GM_registerMenuCommand',
      '// @grant        unsafeWindow',
      '// @connect      unipus.cn',
      '// @connect      ucontent.cdn.unipus.cn',
      '// @connect      tk.enncy.cn',
      '// @connect      api.deepseek.com',
      '// @connect      api.openai.com',
      '// @connect      openrouter.ai',
      '// @connect      generativelanguage.googleapis.com',
      '// @connect      dashscope.aliyuncs.com',
      '// @connect      ark.cn-beijing.volces.com',
      '// @connect      api.siliconflow.cn',
      '// @connect      api.groq.com',
      '// @connect      asr.tencentcloudapi.com',
      '// @connect      127.0.0.1',
      '// @connect      localhost',
      '// @connect      *',
      '// ==/UserScript==',
    ].join('\n') + '\n'
  );
}

// 正式安装版从本 Fork 的 Release 更新，绝不指向上游仓库，避免被覆盖。
export const USERSCRIPT_BANNER = buildBanner({ includeExternalUpdateUrls: true });
export const READABLE_USERSCRIPT_BANNER = buildBanner({ includeExternalUpdateUrls: false });

async function bundleVariant({ targetFile, banner, minify }) {
  const bundle = await rolldown({
    input: path.join(projectRoot, 'src', 'index.ts'),
    platform: 'browser',
    transform: {
      define: {
        __APP_VERSION__: JSON.stringify(appVersion),
      },
    },
  });
  const output = await bundle.generate({
    format: 'iife',
    minify,
    sourcemap: false,
  });
  await bundle.close();
  const code = output.output[0].code;
  const finalScript = `${banner}\n${code}`;
  await writeFile(targetFile, finalScript, 'utf8');
  const kb = (Buffer.byteLength(finalScript, 'utf8') / 1024).toFixed(1);
  console.log(`[build] Generated ${targetFile} (${kb} KB)`);
}

async function main() {
  await mkdir(distDir, { recursive: true });
  await Promise.all([
    bundleVariant({
      targetFile: outFile,
      banner: USERSCRIPT_BANNER,
      minify: true,
    }),
    bundleVariant({
      targetFile: readableOutFile,
      banner: READABLE_USERSCRIPT_BANNER,
      minify: false,
    }),
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[build] Failed:', err);
    process.exit(1);
  });
}
