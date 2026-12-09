/**
 * verify-tools.mjs —— 用 **DSH 真实的校验器** 验我手写的 ToolDefinition。
 *
 * 为什么需要这个：
 *   `plugins/dsh-filmflow/index.js` 里的四个工具是**手写对象**，不是 `defineTool(...)`
 *   造出来的 —— 因为 `defineTool` 从 `@deepseek-ai/dsh-tools` 导出，而插件目录没有
 *   node_modules、那个包也不在祖先路径上，import 解析不到（插件必须保持零依赖）。
 *
 *   手写就有"形状对不对"的风险。离线自测用的是假 ctx，只证明了我的 execute 逻辑，
 *   **证明不了 DSH 认不认这个对象**。
 *
 *   好在 `ToolRuntime.register` 的实现里，真正会抛错的只有三处：
 *     · `output` 必须是对象、`output.render` 必须是函数
 *     · `assertSupportedJsonSchema(output.schema)` 必须过
 *     · 名字不能是保留的 RUN_CODE_NAME
 *   而 `assertSupportedJsonSchema` 是**纯函数、不需要 ctx** —— 所以可以真的调它。
 *
 * 这个脚本就是干这个的。它 import 的是 DSH 安装目录里那份真包，不是复制品。
 *
 * 跑法：node plugins/dsh-filmflow/tools/verify-tools.mjs
 */

import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';

const DSH_TOOLS =
  'E:\\deepseek harness workspace1\\.dsh-new\\0.1.7-rc.2\\node_modules\\@deepseek-ai\\dsh-tools\\lib\\index.js';

let bad = 0;
let good = 0;
const check = (ok, label, detail) => {
  if (ok) {
    good++;
    console.log('  ✓ ' + label);
  } else {
    bad++;
    console.log('  ✗ ' + label + (detail ? '  → ' + detail : ''));
  }
};

console.log('dsh-tools 真包: ' + DSH_TOOLS);
if (!existsSync(DSH_TOOLS)) {
  console.log('  ✗ 找不到 DSH 的真包，这个验证跑不了');
  process.exitCode = 1;
} else {
  const mod = await import(pathToFileURL(DSH_TOOLS).href);
  const { assertSupportedJsonSchema } = mod;

  console.log('\n1) 真校验器拿到了吗');
  check(typeof assertSupportedJsonSchema === 'function', 'assertSupportedJsonSchema 是真函数');

  // 先确认这个校验器**真的会拒**（否则"过了"没有意义）
  console.log('\n2) 反向验证：这个校验器确实会拒东西');
  let threw = false;
  try {
    assertSupportedJsonSchema({ type: '不存在的类型' });
  } catch {
    threw = true;
  }
  check(threw, '喂一个非法 schema，它确实抛了（说明"通过"是有意义的）');

  console.log('\n3) 我的插件注册的工具，逐个过真校验器');
  process.env.DSH_FILMFLOW_TRACE = ''; // 测试不该污染真实日志
const { apply } = await import('../index.js');
  const tools = [];
  const routes = {};
  apply(
    {
      effect: (f) => {
        f();
      },
      webServer: {
        register: (r) => {
          routes[r.path] = r;
          return () => {};
        },
      },
      tools: {
        register: (t) => {
          tools.push(t);
          return () => {};
        },
      },
    },
    { roots: ['E:\\deepseek harness workspace1\\plugins\\dsh-filmflow\\tools\\fixture'] },
  );

  check(tools.length === 7, '插件注册了 7 个工具（board / node / propose / apply / set_media / search / sync）', String(tools.length));

  for (const t of tools) {
    const N = t.name;
    // register() 里的三条硬校验，逐条照做
    const outOk = t.output !== undefined && typeof t.output === 'object' && typeof t.output.render === 'function';
    check(outOk, N + '：output 形状对（register 的第一道）');
    if (!outOk) continue;

    let schemaOk = true;
    let why = '';
    try {
      assertSupportedJsonSchema(t.output.schema);
    } catch (e) {
      schemaOk = false;
      why = String((e && e.message) || e);
    }
    check(schemaOk, N + '：output.schema 过了 DSH 的真校验器', why);

    // 入参 schema 也过一遍（register 不查它，但模型看到的就是它）
    let paramOk = true;
    let pwhy = '';
    try {
      assertSupportedJsonSchema(t.parameters);
    } catch (e) {
      paramOk = false;
      pwhy = String((e && e.message) || e);
    }
    check(paramOk, N + '：parameters 也是合法 JSON Schema', pwhy);

    check(
      typeof t.parameters === 'object' && t.parameters.type === 'object' && !!t.parameters.properties,
      N + '：parameters 是 object 型（模型按它填参）',
    );
    check(typeof t.execute === 'function', N + '：execute 是函数');
    check(typeof t.description === 'string' && t.description.length > 20, N + '：description 足够长');
  }

  console.log('\n4) 工具名不能撞 DSH 保留名');
  // register 里唯一被特殊拦的是 RUN_CODE_NAME（PTC 传输用的）
  const reserved = mod.RUN_CODE_NAME ?? 'unknown';
  console.log('   保留名 = ' + reserved);
  check(
    tools.every((t) => t.name !== reserved),
    '四个名字都不撞保留名',
  );
  check(
    tools.every((t) => /^filmflow_/.test(t.name)),
    '七个名字都带 filmflow_ 前缀（不会跟内置工具撞）',
  );
}

console.log('\n' + (bad === 0 ? '全部通过 ✓ 手写的 ToolDefinition 形状是对的' : bad + ' 项失败 ✗'));
process.exitCode = bad === 0 ? 0 : 1;
