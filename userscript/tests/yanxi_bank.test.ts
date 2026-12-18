import { describe, expect, it, vi } from 'vitest';
import { validateConfig } from '../src/core/config';
import { extractConfigSecrets } from '../src/core/logger';
import {
  YANXI_QUERY_URL,
  YanxiQuestionBank,
  buildYanxiQuery,
  isYanxiConfigured,
  normalizeYanxiAnswer,
  shouldUseYanxiQuestion,
  type YanxiTransportRequest,
} from '../src/api/yanxiBank';
import type { Question } from '../src/types/models';
import { TaskOrchestrator } from '../src/solvers/orchestrator';

function question(overrides: Partial<Question>): Question {
  return {
    number: 1,
    text: '',
    q_type: 'SINGLE_CHOICE',
    ...overrides,
  };
}

describe('言溪题库配置', () => {
  it('默认启用言溪但必须填写 token 才视为已配置', () => {
    const empty = validateConfig({});
    expect(empty.yanxi_enabled).toBe(true);
    expect(empty.yanxi_timeout).toBe(30);
    expect(empty.yanxi_cache).toBe(true);
    expect(isYanxiConfigured(empty)).toBe(false);

    const ready = validateConfig({
      yanxi_enabled: true,
      yanxi_token: '  user-token  ',
      yanxi_timeout: 200,
    });
    expect(ready.yanxi_token).toBe('user-token');
    expect(ready.yanxi_timeout).toBe(120);
    expect(isYanxiConfigured(ready)).toBe(true);
  });

  it('言溪 token 会进入日志脱敏列表', () => {
    const cfg = validateConfig({ yanxi_token: 'secret-yanxi-token' });
    expect(extractConfigSecrets(cfg)).toContain('secret-yanxi-token');
  });
});

describe('言溪查题请求转换', () => {
  it('只把选择、判断、填空等题库型题目路由到言溪', () => {
    expect(shouldUseYanxiQuestion(question({ q_type: 'SINGLE_CHOICE' }))).toBe(true);
    expect(shouldUseYanxiQuestion(question({ q_type: 'MULTIPLE_CHOICE' }))).toBe(true);
    expect(shouldUseYanxiQuestion(question({ q_type: 'TRUE_FALSE' }))).toBe(true);
    expect(shouldUseYanxiQuestion(question({ q_type: 'FILL_IN' }))).toBe(true);
    expect(shouldUseYanxiQuestion(question({ q_type: 'BANKED_CLOZE' }))).toBe(true);

    expect(shouldUseYanxiQuestion(question({ q_type: 'LISTENING_CHOICE' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'LISTENING_FILL_IN' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'VIDEO_CHOICE' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'RECORD' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'ORAL_ALOUD' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'TEXT' }))).toBe(false);
    expect(shouldUseYanxiQuestion(question({ q_type: 'DISCUSSION_BOARD' }))).toBe(false);
  });

  it('把单选结构化为题干、选项和 single 类型', () => {
    const q = question({
      number: 3,
      text: 'Choose the best answer.',
      options: [
        { letter: 'A', text: 'Alpha' },
        { letter: 'B', text: 'Beta' },
      ],
    });
    expect(buildYanxiQuery(q)).toEqual({
      title: 'Choose the best answer.',
      options: 'A. Alpha\nB. Beta',
      type: 'single',
    });
  });

  it('把多选、判断和填空映射成言溪题型', () => {
    expect(buildYanxiQuery(question({ q_type: 'MULTIPLE_CHOICE' })).type).toBe('multiple');
    expect(buildYanxiQuery(question({ q_type: 'TRUE_FALSE' })).type).toBe('judgement');
    expect(
      buildYanxiQuery(
        question({
          q_type: 'FILL_IN',
          text: 'Complete the sentence.',
          answer_count: 2,
        }),
      ).type,
    ).toBe('completion');
  });
});

describe('言溪 /query 客户端', () => {
  it('POST 到固定域名、发送 token 并缓存同一道题', async () => {
    const calls: YanxiTransportRequest[] = [];
    const bank = new YanxiQuestionBank({
      config: validateConfig({ yanxi_token: 'tk-test-token', yanxi_cache: true }),
      transport: async (request) => {
        calls.push(request);
        return {
          status: 200,
          text: JSON.stringify({
            code: 1,
            message: '请求成功',
            data: { answer: 'B', question: 'Choose the best answer.', times: 99 },
          }),
        };
      },
    });
    const q = question({
      text: 'Choose the best answer.',
      options: [
        { letter: 'A', text: 'Alpha' },
        { letter: 'B', text: 'Beta' },
      ],
    });

    const first = await bank.answerQuestion(q);
    const second = await bank.answerQuestion(q);
    expect(first.ok).toBe(true);
    expect(first.normalizedAnswer).toBe('B');
    expect(first.times).toBe(99);
    expect(second.fromCache).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(YANXI_QUERY_URL);
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].data ?? '{}')).toMatchObject({
      token: 'tk-test-token',
      title: 'Choose the best answer.',
      options: 'A. Alpha\nB. Beta',
      type: 'single',
      v: 2,
    });
  });

  it('code=0 时返回未命中且不缓存失败', async () => {
    let calls = 0;
    const bank = new YanxiQuestionBank({
      config: validateConfig({ yanxi_token: 'tk-test-token' }),
      transport: async () => {
        calls += 1;
        return {
          status: 200,
          text: JSON.stringify({
            code: 0,
            message: '题目搜索不到',
            data: { answer: '很抱歉, 题目搜索不到。', times: 10 },
          }),
        };
      },
    });
    const result = await bank.answerQuestion(question({ text: 'Unknown question' }));
    expect(result.ok).toBe(false);
    expect(result.normalizedAnswer).toBe('');
    expect(result.message).toContain('搜索不到');
    expect(calls).toBe(1);
  });

  it('通过 /info 验证 token 并显示剩余次数', async () => {
    let seenUrl = '';
    const bank = new YanxiQuestionBank({
      config: validateConfig({ yanxi_token: 'tk-info-token' }),
      transport: async (request) => {
        seenUrl = request.url;
        return {
          status: 200,
          text: JSON.stringify({
            code: 1,
            message: '请求成功',
            data: { times: 321, use_times: 10, success_times: 8 },
          }),
        };
      },
    });
    const result = await bank.testConnection(5);
    expect(seenUrl).toContain('https://tk.enncy.cn/info?token=tk-info-token');
    expect(result.apiOk).toBe(true);
    expect(result.apiStatus).toContain('321');
  });
});

describe('言溪答案规范化', () => {
  const choice = question({
    q_type: 'SINGLE_CHOICE',
    options: [
      { letter: 'A', text: '中国' },
      { letter: 'B', text: '美国' },
    ],
  });

  it('识别字母、选项正文和数字序号', () => {
    expect(normalizeYanxiAnswer(choice, '答案：B')).toBe('B');
    expect(normalizeYanxiAnswer(choice, '美国')).toBe('B');
    expect(normalizeYanxiAnswer(choice, '2')).toBe('B');
  });

  it('规范多选、判断、排序和填空答案', () => {
    const multiple = question({
      q_type: 'MULTIPLE_CHOICE',
      options: [
        { letter: 'A', text: 'Alpha option' },
        { letter: 'B', text: 'Beta option' },
        { letter: 'C', text: 'Gamma option' },
        { letter: 'D', text: 'Delta option' },
      ],
    });
    expect(normalizeYanxiAnswer(multiple, '正确选项为 A、C')).toBe('AC');
    expect(normalizeYanxiAnswer(question({ q_type: 'TRUE_FALSE' }), '错误')).toBe('F');
    expect(
      normalizeYanxiAnswer(
        question({
          q_type: 'SORTING',
          options: [
            { letter: 'A', text: 'one' },
            { letter: 'B', text: 'two' },
            { letter: 'C', text: 'three' },
          ],
        }),
        'C A B',
      ),
    ).toBe('C A B');
    expect(
      normalizeYanxiAnswer(
        question({ q_type: 'FILL_IN', answer_count: 2 }),
        '1. apple\n2. books',
      ),
    ).toBe('1.apple 2.books');
  });
});

describe('言溪未命中回退原 LLM', () => {
  it('题库返回失败后把同一道题并入原 LLM 请求', async () => {
    const answerQuestion = vi.fn().mockResolvedValue({
      ok: false,
      answer: '',
      normalizedAnswer: '',
      matchedQuestion: '',
      ai: false,
      times: 100,
      code: 0,
      message: '请求失败',
    });
    const ask = vi.fn().mockResolvedValue('1. B');
    const orchestrator = new TaskOrchestrator({
      config: validateConfig({
        yanxi_enabled: true,
        yanxi_token: 'yanxi-token',
        base_url: 'https://api.test/v1',
        api_key: 'llm-key',
        model: 'llm-model',
      }),
      yanxiClient: {
        enabled: true,
        answerQuestion,
      } as never,
      aiClient: {
        enabled: true,
        ask,
      } as never,
    });
    const q = question({
      text: 'Choose the best answer.',
      options: [
        { letter: 'A', text: 'Alpha' },
        { letter: 'B', text: 'Beta' },
      ],
    });
    const method = orchestrator as unknown as {
      _askV2Questions(
        questions: readonly Question[],
        doc: Document,
        options: Record<string, unknown>,
        signal?: AbortSignal,
      ): Promise<string[] | null>;
    };

    const answers = await method._askV2Questions([q], document, {});

    expect(answerQuestion).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(String(ask.mock.calls[0]?.[0] ?? '')).toContain('Choose the best answer.');
    expect(answers).toEqual(['B']);
  });

  it('题库命中时不再调用原 LLM', async () => {
    const answerQuestion = vi.fn().mockResolvedValue({
      ok: true,
      answer: 'A',
      normalizedAnswer: 'A',
      matchedQuestion: 'Choose the best answer.',
      ai: false,
      times: 99,
      code: 1,
      message: '请求成功',
    });
    const ask = vi.fn().mockResolvedValue('1. B');
    const orchestrator = new TaskOrchestrator({
      config: validateConfig({
        yanxi_enabled: true,
        yanxi_token: 'yanxi-token',
        base_url: 'https://api.test/v1',
        api_key: 'llm-key',
        model: 'llm-model',
      }),
      yanxiClient: {
        enabled: true,
        answerQuestion,
      } as never,
      aiClient: {
        enabled: true,
        ask,
      } as never,
    });
    const q = question({
      text: 'Choose the best answer.',
      options: [
        { letter: 'A', text: 'Alpha' },
        { letter: 'B', text: 'Beta' },
      ],
    });
    const method = orchestrator as unknown as {
      _askV2Questions(
        questions: readonly Question[],
        doc: Document,
        options: Record<string, unknown>,
        signal?: AbortSignal,
      ): Promise<string[] | null>;
    };

    const answers = await method._askV2Questions([q], document, {});

    expect(answerQuestion).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    expect(answers).toEqual(['A']);
  });
});
