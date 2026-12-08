import { spawn } from 'node:child_process';

const Kind = Symbol.for('TypeBox.Kind');

function stringSchema(description) {
  return { type: 'string', description, [Kind]: 'String' };
}

const parameters = {
  type: 'object',
  properties: {
    image: stringSchema('图片路径或 URL'),
    path: stringSchema('图片路径或 URL（别名）'),
    url: stringSchema('图片 URL（别名）'),
    image_path: stringSchema('图片路径（别名）'),
    imagePath: stringSchema('图片路径（别名）'),
    filePath: stringSchema('图片路径（别名）'),
    prompt: stringSchema('可选，针对图片的提问'),
  },
  additionalProperties: false,
  [Kind]: 'Object',
};

function runModlens(image) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('modlens', ['analyze', image], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, kind: 'missing', error: String(error?.message || error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        resolve({ ok: false, kind: 'error', error: 'modlens 读取超时。' });
      }
    }, 120000);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const missing = error?.code === 'ENOENT';
        resolve({
          ok: false,
          kind: missing ? 'missing' : 'error',
          error: missing ? '未找到 modlens 命令。请先安装并配置 ModLens。' : String(error?.message || error),
        });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve({ ok: true, stdout, stderr });
        } else {
          resolve({
            ok: false,
            kind: 'error',
            error: stderr.trim() || stdout.trim() || `modlens 退出码 ${code}。`,
          });
        }
      }
    });
  });
}

export const main = {
  apply(ctx) {
    ctx.tools.register({
      name: 'modlens_read_image',
      description: '读取图片路径或 URL，返回 ModLens 视觉引擎生成的文字证据。',
      parameters,
      meta: {
        isReadOnly: true,
        isDestructive: false,
        isConcurrencySafe: true,
        isOpenWorld: true,
      },
      async execute(args) {
        const image = String(
          args?.image ??
          args?.path ??
          args?.url ??
          args?.image_path ??
          args?.imagePath ??
          args?.filePath ??
          ''
        ).trim();
        if (!image) {
          return { content: [{ type: 'text', text: '请提供图片路径或 URL。' }] };
        }
        const result = await runModlens(image);
        if (!result.ok) {
          const text = result.kind === 'missing'
            ? result.error
            : `无法读取图片：${result.error}`;
          if (result.kind === 'missing') {
            return { content: [{ type: 'text', text }] };
          }
          return { content: [{ type: 'text', text }], isError: true };
        }
        const text = result.stdout.trim() || result.stderr.trim() || 'ModLens 未返回内容。';
        return { content: [{ type: 'text', text }] };
      },
    });
  },
};

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
