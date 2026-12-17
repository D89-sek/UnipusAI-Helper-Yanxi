/**
 * 言溪题库适配层。
 *
 * 公开接口文档：https://tk.enncy.cn/tk/article?uid=8ca2dbdd621943c4ba98ebba4d56e568
 * - POST /query 查题，返回 { code, data: { answer, question, times, ... }, message }
 * - GET  /info  查询凭证剩余次数
 *
 * 该模块只与固定的言溪域名通信，不会把用户 token 发往其他地址。
 */

import type { Question, UserConfig } from '../types/models';
import { questionAnswerCount, questionTypeName } from '../types/models';
import {
  cleanDirectTextAnswer,
  lettersFromOptionText,
  parseBankedAnswer,
  parseChoiceLetters,
  parseLinkAnswer,
  parseMatchingLetters,
  parseParagraphLetters,
  parseSortingOrder,
} from '../core/answerParser';
import { normalizeTrueFalse } from '../core/accuracyControl';
import { base64Encode } from '../core/crypto';
import { gmRequestPromise } from '../core/gm';
import type { ApiTestResult } from './aiClient';

export const YANXI_BASE_URL = 'https://tk.enncy.cn';
export const YANXI_QUERY_URL = `${YANXI_BASE_URL}/query`;
export const YANXI_INFO_URL = `${YANXI_BASE_URL}/info`;

export type YanxiQuestionType =
  | 'single'
  | 'multiple'
  | 'judgement'
  | 'completion'
  | 'unknown';

export interface YanxiQueryInput {
  title: string;
  options?: string;
  type?: YanxiQuestionType;
  /** 与 suggestion_title 中的 [图片N] 顺序一一对应。 */
  images?: string[];
  suggestion_title?: string;
  suggestion_options?: string;
  more?: boolean;
}

export interface YanxiQueryResult {
  ok: boolean;
  answer: string;
  matchedQuestion: string;
  ai: boolean;
  times: number | null;
  code: number;
  message: string;
  statusCode?: number;
  fromCache?: boolean;
}

export interface YanxiAnswerResult extends YanxiQueryResult {
  normalizedAnswer: string;
}

export interface YanxiInfoResult {
  ok: boolean;
  times: number | null;
  useTimes: number | null;
  successTimes: number | null;
  message: string;
  code: number;
  statusCode?: number;
}

export interface YanxiTransportRequest {
  url: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  data?: string;
  timeoutMs: number;
  responseType?: 'text' | 'arraybuffer';
}

export interface YanxiTransportResponse {
  status: number;
  text?: string;
  response?: unknown;
  headers?: string;
}

export type YanxiTransport = (
  request: YanxiTransportRequest,
) => Promise<YanxiTransportResponse>;

export interface YanxiQuestionBankOptions {
  config: Partial<UserConfig> | UserConfig;
  transport?: YanxiTransport;
  log?: (message: string) => void;
  cache?: Map<string, YanxiQueryResult>;
  now?: () => number;
}

const MAX_CACHE_ENTRIES = 500;
const MAX_MATERIALS = 6;
const MAX_MATERIAL_CHARS = 7000;
const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function toArrayBuffer(value: unknown): ArrayBuffer | null {
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  }
  if (value && Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
    return value as ArrayBuffer;
  }
  return null;
}

function defaultTransport(): YanxiTransport {
  return async (request) => {
    const response = await gmRequestPromise({
      method: request.method,
      url: request.url,
      headers: request.headers,
      data: request.data,
      timeout: request.timeoutMs,
      responseType: request.responseType ?? 'text',
    });
    return {
      status: response.status,
      text: response.text,
      response: response.response,
      headers: response.headers,
    };
  };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function compactText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeErrorText(value: unknown): string {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

export function isYanxiConfigured(config: Partial<UserConfig> | null | undefined): boolean {
  if (!config) return false;
  return Boolean(
    config.yanxi_enabled !== false &&
      String(config.yanxi_token ?? '').trim(),
  );
}

export const YANXI_QUESTION_TYPES: ReadonlySet<string> = new Set([
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'TRUE_FALSE',
  'FILL_IN',
  'BANKED_CLOZE',
  'DROPDOWN_SELECT',
  'VOCABULARY_TEST',
  'SORTING',
  'MATCHING',
  'PARAGRAPH_MATCH',
  'LINK_MATCH',
]);

/**
 * 混合路由：仅把靠题库检索的客观题交给言溪。
 * 听力、视频、口语、录音、翻译/写作、讨论等继续走原 LLM / STT / TTS 配置。
 */
export function shouldUseYanxiQuestion(question: Question): boolean {
  const name = questionTypeName(question);
  if (!YANXI_QUESTION_TYPES.has(name)) return false;
  const directions = String(question.directions ?? '');
  if (/\b(?:listen(?:ing)?|audio|video|speak(?:ing)?|oral)\b|听力|音频|视频|口语|朗读/i.test(directions)) {
    return false;
  }
  try {
    if (question.group?.querySelector?.('audio, video')) return false;
  } catch {
    // 非 DOM 测试对象忽略
  }
  return true;
}

export function mapQuestionTypeToYanxi(question: Pick<Question, 'q_type'>): YanxiQuestionType {
  const name = questionTypeName(question);
  if (
    ['SINGLE_CHOICE', 'LISTENING_CHOICE', 'VIDEO_CHOICE', 'VOCABULARY_TEST'].includes(name)
  ) {
    return 'single';
  }
  if (name === 'MULTIPLE_CHOICE') return 'multiple';
  if (name === 'TRUE_FALSE') return 'judgement';
  if (
    [
      'FILL_IN',
      'BANKED_CLOZE',
      'LISTENING_FILL_IN',
      'DROPDOWN_SELECT',
      'MATCHING',
      'PARAGRAPH_MATCH',
    ].includes(name)
  ) {
    return 'completion';
  }
  return 'unknown';
}

function optionLines(question: Question): string[] {
  const options = question.options ?? [];
  if (options.length) {
    return options.map((option, index) => {
      const letter = String(option.letter || String.fromCharCode(65 + index)).trim();
      return `${letter}. ${String(option.text ?? '').trim()}`;
    });
  }
  const banked = question.banked_options ?? [];
  if (banked.length) return banked.map((value) => String(value ?? '').trim()).filter(Boolean);
  if (questionTypeName(question) === 'LINK_MATCH') {
    return (question.link_items ?? [])
      .filter((item) => item.side === 'left')
      .map((item, index) => `${String.fromCharCode(65 + index)}. ${String(item.text ?? '').trim()}`);
  }
  return [];
}

function fillContext(question: Question): string {
  const name = questionTypeName(question);
  if (
    ![
      'FILL_IN',
      'BANKED_CLOZE',
      'LISTENING_FILL_IN',
      'DROPDOWN_SELECT',
      'MATCHING',
      'PARAGRAPH_MATCH',
    ].includes(name)
  ) {
    return '';
  }
  const texts: string[] = [];
  for (const blank of question.banked_blanks ?? []) {
    const body = [
      blank.sentence,
      blank.statement,
      blank.context,
      blank.left_context && blank.right_context
        ? `${blank.left_context} ___ ${blank.right_context}`
        : '',
      blank.label ? `[${blank.label}]` : '',
    ]
      .map((value) => String(value ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (body.length) texts.push(body.join(' '));
  }
  return texts.join('\n');
}

/** 将脚本解析后的 Question 转成言溪 `/query` 所需参数。 */
export function buildYanxiQuery(question: Question): YanxiQueryInput {
  const stem = String(question.text ?? '').trim();
  const context = fillContext(question);
  const title = context && !stem.includes(context) ? `${stem}\n${context}`.trim() : stem;
  const options = optionLines(question).join('\n');
  return {
    title: title || stem || `题目 ${question.number}`,
    ...(options ? { options } : {}),
    type: mapQuestionTypeToYanxi(question),
  };
}

function imageMimeFromUrl(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes('.jpg') || lower.includes('.jpeg')) return 'image/jpeg';
  if (lower.includes('.webp')) return 'image/webp';
  if (lower.includes('.gif')) return 'image/gif';
  return 'image/png';
}

function responseHeader(headers: string | undefined, name: string): string {
  if (!headers) return '';
  const lower = name.toLowerCase();
  for (const line of headers.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    if (line.slice(0, index).trim().toLowerCase() === lower) {
      return line.slice(index + 1).trim();
    }
  }
  return '';
}

interface ImageSlot {
  slot: 'stem' | 'option';
  optionIndex?: number;
  element: HTMLImageElement;
}

function collectImageSlots(question: Question): ImageSlot[] {
  const root = question.element;
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const slots: ImageSlot[] = [];
  const seen = new Set<HTMLImageElement>();
  const push = (slot: ImageSlot): void => {
    if (slots.length >= MAX_IMAGES || seen.has(slot.element)) return;
    seen.add(slot.element);
    slots.push(slot);
  };
  for (const option of question.options ?? []) {
    const optionElement = option.element;
    if (!optionElement || typeof optionElement.querySelectorAll !== 'function') continue;
    const optionIndex = (question.options ?? []).indexOf(option);
    for (const image of Array.from(optionElement.querySelectorAll('img'))) {
      push({ slot: 'option', optionIndex, element: image as HTMLImageElement });
    }
  }
  for (const image of Array.from(root.querySelectorAll('img'))) {
    const img = image as HTMLImageElement;
    if (slots.some((slot) => slot.element === img)) continue;
    const insideOption = (question.options ?? []).some(
      (option) => option.element && option.element.contains(img),
    );
    if (!insideOption) push({ slot: 'stem', element: img });
  }
  return slots;
}

async function imageToDataUrl(
  image: HTMLImageElement,
  timeoutMs: number,
  transport: YanxiTransport,
): Promise<string | null> {
  const src = String(image.currentSrc || image.getAttribute('src') || '').trim();
  if (!src) return null;
  if (/^data:image\//i.test(src)) return src;
  if (!/^https?:\/\//i.test(src) && !src.startsWith('//')) return null;
  const url = src.startsWith('//') ? `https:${src}` : src;
  try {
    const response = await transport({
      url,
      method: 'GET',
      timeoutMs: Math.max(3000, Math.min(20000, timeoutMs)),
      responseType: 'arraybuffer',
    });
    if (response.status < 200 || response.status >= 300) return null;
    const buffer = toArrayBuffer(response.response);
    if (!buffer || !buffer.byteLength || buffer.byteLength > MAX_IMAGE_BYTES) return null;
    const headerType = responseHeader(response.headers, 'content-type').split(';')[0].trim();
    const mime = /^image\//i.test(headerType) ? headerType : imageMimeFromUrl(url);
    return `data:${mime};base64,${base64Encode(new Uint8Array(buffer))}`;
  } catch {
    return null;
  }
}

async function attachQuestionImages(
  question: Question,
  input: YanxiQueryInput,
  timeoutMs: number,
  transport: YanxiTransport,
): Promise<YanxiQueryInput> {
  const slots = collectImageSlots(question);
  if (!slots.length) return input;
  const images: string[] = [];
  const placeholders = new Map<ImageSlot, string>();
  for (const slot of slots) {
    const dataUrl = await imageToDataUrl(slot.element, timeoutMs, transport);
    if (!dataUrl) continue;
    images.push(dataUrl);
    placeholders.set(slot, `[图片${images.length}]`);
  }
  if (!images.length) return input;

  const stemMarks = slots
    .filter((slot) => slot.slot === 'stem')
    .map((slot) => placeholders.get(slot))
    .filter(Boolean);
  const suggestionTitle = stemMarks.length
    ? `${input.title} ${stemMarks.join(' ')}`.trim()
    : input.title;

  let suggestionOptions: string | undefined;
  if (input.options) {
    const lines = input.options.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const marks = slots
        .filter((slot) => slot.slot === 'option' && slot.optionIndex === index)
        .map((slot) => placeholders.get(slot))
        .filter(Boolean);
      if (marks.length) lines[index] = `${lines[index]} ${marks.join(' ')}`;
    }
    suggestionOptions = lines.join('\n');
  }

  return {
    ...input,
    images,
    suggestion_title: suggestionTitle,
    ...(suggestionOptions ? { suggestion_options: suggestionOptions } : {}),
  };
}

function choiceOptionTexts(question: Question): Array<{ letter: string; text: string }> {
  return (question.options ?? []).map((option, index) => ({
    letter: String(option.letter || String.fromCharCode(65 + index)).toUpperCase(),
    text: String(option.text ?? '').trim(),
  }));
}

function collapseForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s.,，。;；:：!?！？'"“”‘’()（）[\]【】<>《》\-—_/]+/g, '')
    .trim();
}

function lettersFromLooseChoiceText(
  raw: string,
  options: ReadonlyArray<{ letter: string; text: string }>,
): string[] {
  const normalized = collapseForMatch(raw);
  if (!normalized) return [];
  const hits: string[] = [];
  for (const option of options) {
    const candidate = collapseForMatch(option.text);
    if (!candidate) continue;
    if (
      normalized === candidate ||
      (candidate.length >= 2 && normalized.includes(candidate)) ||
      (normalized.length >= 2 && candidate.includes(normalized))
    ) {
      hits.push(option.letter);
    }
  }
  return [...new Set(hits)];
}

function choiceLettersFromRaw(
  raw: string,
  options: ReadonlyArray<{ letter: string; text: string }>,
): string[] {
  const valid = options.map((option) => option.letter);
  const direct = parseChoiceLetters(raw, valid);
  if (direct.length) return direct;
  const upper = raw.trim().toUpperCase();
  const leading = /^(?:答案|正确答案|ANSWER|选(?:择)?)?\s*[：:]?\s*([A-Z])(?=$|[\s.、,，;；:：)）])/i.exec(
    upper,
  );
  if (leading) {
    const letter = leading[1].toUpperCase();
    if (valid.includes(letter)) return [letter];
  }
  const labeled = /(?:答案|正确答案|正确选项|ANSWER)\s*(?:是|为|:|：)?\s*([A-Z](?:[\s,，、;；&+]*[A-Z])*)/i.exec(
    upper,
  );
  if (labeled) {
    const parsed = parseChoiceLetters(labeled[1], valid);
    if (parsed.length) return parsed;
  }
  const numeric = Number(upper);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= valid.length) {
    return [valid[numeric - 1]];
  }
  return [];
}

function formatNumbered(values: readonly string[]): string {
  return values
    .map((value, index) => (value ? `${index + 1}.${value}` : ''))
    .filter(Boolean)
    .join(' ');
}

/**
 * 把言溪返回的自由文本答案规范成脚本执行器能识别的形式。
 * 该函数不访问网络，便于单元测试。
 */
export function normalizeYanxiAnswer(question: Question, rawAnswer: unknown): string {
  const raw = String(rawAnswer ?? '').trim();
  if (!raw) return '';
  const name = questionTypeName(question);
  const options = choiceOptionTexts(question);
  const upper = raw.toUpperCase();

  if (
    ['SINGLE_CHOICE', 'LISTENING_CHOICE', 'VIDEO_CHOICE', 'VOCABULARY_TEST'].includes(name)
  ) {
    let letters = choiceLettersFromRaw(raw, options);
    if (!letters.length) {
      letters = lettersFromOptionText(raw, question).filter((letter) =>
        options.some((option) => option.letter === letter.toUpperCase()),
      );
    }
    if (!letters.length) letters = lettersFromLooseChoiceText(raw, options);
    if (letters.length) return letters[0].toUpperCase();
    return raw;
  }

  if (name === 'MULTIPLE_CHOICE') {
    let letters = choiceLettersFromRaw(raw, options);
    if (!letters.length) letters = lettersFromOptionText(raw, question);
    if (!letters.length) letters = lettersFromLooseChoiceText(raw, options);
    if (letters.length) return [...new Set(letters)].join('');
    return raw;
  }

  if (name === 'TRUE_FALSE') {
    const normalized = normalizeTrueFalse(raw);
    if (normalized) return normalized;
    const letter = choiceLettersFromRaw(raw, options)[0];
    if (letter) {
      const option = options.find((candidate) => candidate.letter === letter);
      const fromText = option ? normalizeTrueFalse(option.text) : '';
      if (fromText) return fromText;
    }
    return raw;
  }

  if (name === 'SORTING') {
    const valid = options.length ? options.map((option) => option.letter) : 'ABCDEFGH'.split('');
    const order = parseSortingOrder(raw, valid);
    return order.length ? order.join(' ') : raw;
  }

  if (name === 'MATCHING' || name === 'PARAGRAPH_MATCH') {
    const count = Math.max(1, questionAnswerCount(question) || question.banked_blanks?.length || 1);
    const pool =
      question.banked_options?.length
        ? question.banked_options.map((letter) => String(letter).toUpperCase())
        : name === 'MATCHING'
          ? [...'ABCDEFGH']
          : [...'ABCDEFGHIJKLMNO'];
    const letters =
      name === 'MATCHING'
        ? parseMatchingLetters(raw, count, pool)
        : parseParagraphLetters(raw, count, pool);
    if (letters.length === count && letters.every(Boolean)) {
      return formatNumbered(letters);
    }
    return raw;
  }

  if (name === 'LINK_MATCH') {
    const prompts = (question.link_items ?? []).filter((item) => item.side === 'right');
    const rightOptions = (question.link_items ?? []).filter((item) => item.side === 'left');
    const pairs = parseLinkAnswer(raw, prompts.length, rightOptions.length);
    if (prompts.length && pairs.length === prompts.length) {
      return pairs
        .sort(([left], [right]) => left - right)
        .map(([index, letter]) => `${index + 1}.${letter}`)
        .join(' ');
    }
    return raw;
  }

  if (
    ['FILL_IN', 'BANKED_CLOZE', 'LISTENING_FILL_IN', 'DROPDOWN_SELECT'].includes(name)
  ) {
    const count = Math.max(1, questionAnswerCount(question) || 1);
    const values = parseBankedAnswer(raw, count).map((value) => value.trim());
    if (values.length === count && values.every(Boolean)) {
      return count === 1 ? values[0] : formatNumbered(values);
    }
    return raw;
  }

  if (name === 'TEXT' || name === 'MY_VOICE_TEXT' || name === 'DISCUSSION_BOARD') {
    return cleanDirectTextAnswer(raw);
  }

  // EVALUATION / 未知题：保留原答案，由后续执行器决定能否解析。
  return raw;
}

export class YanxiQuestionBank {
  readonly enabled: boolean;
  readonly materialMessages: unknown[] = [];
  readonly accumulatedPassages = new Set<string>();
  readonly cache: Map<string, YanxiQueryResult>;

  private readonly _token: string;
  private readonly _timeoutMs: number;
  private readonly _cacheEnabled: boolean;
  private readonly _transport: YanxiTransport;
  private readonly _log: (message: string) => void;
  private readonly _materials: string[] = [];

  constructor(options: YanxiQuestionBankOptions) {
    const config = options.config ?? {};
    this._token = String(config.yanxi_token ?? '').trim();
    this.enabled = isYanxiConfigured(config);
    this._timeoutMs = Math.min(
      120,
      Math.max(5, Number(config.yanxi_timeout ?? 30) || 30),
    ) * 1000;
    this._cacheEnabled = config.yanxi_cache !== false;
    this._transport = options.transport ?? defaultTransport();
    this._log = options.log ?? (() => undefined);
    this.cache = options.cache ?? new Map<string, YanxiQueryResult>();
  }

  forceReset(_id = ''): void {
    this.materialMessages.length = 0;
    this.accumulatedPassages.clear();
    this._materials.length = 0;
  }

  private _addMaterial(text: string, kind: string): boolean {
    const value = String(text ?? '').trim();
    if (!value || this._materials.includes(value)) return false;
    this._materials.push(value);
    while (this._materials.length > MAX_MATERIALS) this._materials.shift();
    this.accumulatedPassages.add(`${kind}:${value.slice(0, 64)}`);
    this.materialMessages.push({ kind, text: value });
    return true;
  }

  addPassageIfNew(text: string): boolean {
    return this._addMaterial(text, '阅读材料');
  }

  addAudioTranscriptIfNew(text: string): boolean {
    return this._addMaterial(text, '音频转写');
  }

  addVideoTranscriptIfNew(text: string): boolean {
    return this._addMaterial(text, '视频转写');
  }

  private _cacheKey(input: YanxiQueryInput): string {
    return JSON.stringify({
      title: input.title,
      options: input.options ?? '',
      type: input.type ?? 'unknown',
      images: input.images ?? [],
      suggestion_title: input.suggestion_title ?? '',
      suggestion_options: input.suggestion_options ?? '',
      more: Boolean(input.more),
    });
  }

  private _rememberCache(key: string, result: YanxiQueryResult): void {
    if (!this._cacheEnabled || !result.ok) return;
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const first = this.cache.keys().next().value as string | undefined;
      if (first !== undefined) this.cache.delete(first);
    }
    this.cache.set(key, result);
  }

  /** 直接调用言溪 `/query`。 */
  async query(input: YanxiQueryInput): Promise<YanxiQueryResult> {
    if (!this.enabled) {
      return {
        ok: false,
        answer: '',
        matchedQuestion: '',
        ai: false,
        times: null,
        code: 0,
        message: '言溪题库未启用或未填写 token',
      };
    }
    const title = String(input.title ?? '').trim();
    if (!title) {
      return {
        ok: false,
        answer: '',
        matchedQuestion: '',
        ai: false,
        times: null,
        code: 0,
        message: '题干为空',
      };
    }
    const body: Record<string, unknown> = {
      token: this._token,
      title,
      type: input.type ?? 'unknown',
      v: 2,
    };
    if (input.options) body.options = input.options;
    if (input.more) body.more = 'true';
    if (input.images?.length && input.suggestion_title) {
      body.images = input.images;
      body.suggestion_title = input.suggestion_title;
      if (input.suggestion_options) body.suggestion_options = input.suggestion_options;
    }

    const key = this._cacheKey(input);
    const cached = this._cacheEnabled ? this.cache.get(key) : undefined;
    if (cached) return { ...cached, fromCache: true };

    try {
      const response = await this._transport({
        url: YANXI_QUERY_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        data: JSON.stringify(body),
        timeoutMs: this._timeoutMs,
        responseType: 'text',
      });
      const text = String(response.text ?? '');
      const payload = parseJsonObject(text);
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          answer: '',
          matchedQuestion: '',
          ai: false,
          times: null,
          code: Number(payload?.code ?? 0) || 0,
          message: normalizeErrorText(payload?.message ?? `HTTP ${response.status}`),
          statusCode: response.status,
        };
      }
      if (!payload) {
        return {
          ok: false,
          answer: '',
          matchedQuestion: '',
          ai: false,
          times: null,
          code: 0,
          message: '言溪返回了非 JSON 响应',
          statusCode: response.status,
        };
      }
      const data = asRecord(payload.data);
      const code = Number(payload.code ?? 0) || 0;
      const answer = String(data.answer ?? '').trim();
      const result: YanxiQueryResult = {
        ok: code === 1 && Boolean(answer),
        answer,
        matchedQuestion: String(data.question ?? '').trim(),
        ai: data.ai === true,
        times: asFiniteNumber(data.times),
        code,
        message: normalizeErrorText(payload.message ?? (code === 1 ? '请求成功' : '请求失败')),
        statusCode: response.status,
      };
      this._rememberCache(key, result);
      return result;
    } catch (error) {
      return {
        ok: false,
        answer: '',
        matchedQuestion: '',
        ai: false,
        times: null,
        code: 0,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** GET `/info`，用于验证 token 和查询剩余次数，不消耗搜题次数。 */
  async info(timeoutMs = this._timeoutMs): Promise<YanxiInfoResult> {
    if (!this.enabled) {
      return {
        ok: false,
        times: null,
        useTimes: null,
        successTimes: null,
        message: '言溪题库未启用或未填写 token',
        code: 0,
      };
    }
    try {
      const url = `${YANXI_INFO_URL}?token=${encodeURIComponent(this._token)}`;
      const response = await this._transport({
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs,
        responseType: 'text',
      });
      const payload = parseJsonObject(String(response.text ?? ''));
      const data = asRecord(payload?.data);
      const code = Number(payload?.code ?? 0) || 0;
      return {
        ok: response.status >= 200 && response.status < 300 && code === 1,
        times: asFiniteNumber(data.times),
        useTimes: asFiniteNumber(data.use_times),
        successTimes: asFiniteNumber(data.success_times),
        message: normalizeErrorText(
          payload?.message ?? (response.status >= 200 && response.status < 300 ? '请求成功' : `HTTP ${response.status}`),
        ),
        code,
        statusCode: response.status,
      };
    } catch (error) {
      return {
        ok: false,
        times: null,
        useTimes: null,
        successTimes: null,
        message: error instanceof Error ? error.message : String(error),
        code: 0,
      };
    }
  }

  async testConnection(timeoutSeconds = 15): Promise<ApiTestResult> {
    const started = Date.now();
    if (!this.enabled) {
      return {
        ok: true,
        apiOk: false,
        apiFail: false,
        apiStatus: '未配置言溪 token',
      };
    }
    const result = await this.info(Math.min(30000, Math.max(3000, timeoutSeconds * 1000)));
    const elapsedMs = Date.now() - started;
    if (result.ok) {
      const quota =
        result.times === null ? '' : ` · 剩余 ${result.times} 次`;
      return {
        ok: true,
        apiOk: true,
        apiFail: false,
        apiStatus: `言溪已连接${quota}`,
        elapsedMs,
        statusCode: result.statusCode,
      };
    }
    return {
      ok: false,
      apiOk: false,
      apiFail: true,
      apiStatus: `言溪连接失败 · ${result.message || '未知错误'}`,
      elapsedMs,
      statusCode: result.statusCode,
      error: result.message,
    };
  }

  /**
   * 查询一道已解析题目。无图片时只请求一次；有材料且首次未命中时，
   * 会把截断后的材料附在标题中再试一次，让言溪 AI 搜题可结合上下文。
   */
  async answerQuestion(
    question: Question,
    options: { includeImages?: boolean; signal?: AbortSignal } = {},
  ): Promise<YanxiAnswerResult> {
    if (!this.enabled) {
      return {
        ok: false,
        answer: '',
        normalizedAnswer: '',
        matchedQuestion: '',
        ai: false,
        times: null,
        code: 0,
        message: '言溪题库未配置 token',
      };
    }
    if (options.signal?.aborted) {
      return {
        ok: false,
        answer: '',
        normalizedAnswer: '',
        matchedQuestion: '',
        ai: false,
        times: null,
        code: 0,
        message: '已停止',
      };
    }
    const base = buildYanxiQuery(question);
    let input =
      options.includeImages === true
        ? await attachQuestionImages(question, base, this._timeoutMs, this._transport)
        : base;
    if (input.images?.length) {
      this._log(`   已附加 ${input.images.length} 张题目图片（言溪多模态）`);
    }
    let result = await this.query(input);
    if (!result.ok && this._materials.length) {
      const material = this._materials.join('\n\n').slice(0, MAX_MATERIAL_CHARS);
      input = {
        ...input,
        title: `${input.title}\n\n[相关材料]\n${material}`,
        ...(input.suggestion_title
          ? { suggestion_title: `${input.suggestion_title}\n\n[相关材料]\n${material}` }
          : {}),
        images: undefined,
        suggestion_title: undefined,
        suggestion_options: undefined,
      };
      this._log('   言溪首次未命中，附加当前材料上下文重试');
      result = await this.query(input);
    }
    const normalizedAnswer = result.ok
      ? normalizeYanxiAnswer(question, result.answer)
      : '';
    if (result.ok) {
      this._log(
        `   言溪命中${result.ai ? '（AI 搜题）' : ''}${result.times === null ? '' : ` · 剩余 ${result.times} 次`}`,
      );
    } else {
      this._log(`   言溪未命中：${result.message || '无答案'}`);
    }
    return { ...result, normalizedAnswer };
  }
}
