// Turning a model reply into data we can trust: find the JSON, then coerce it
// to the task's schema (types, enums, lengths, list sizes).

/** First JSON object in a reply, tolerating code fences and prose around it. */
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {}
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(s.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

const isBlank = (v) =>
  v == null ||
  v === '' ||
  (typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.values(v).every((x) => x === '' || x == null || (Array.isArray(x) && !x.length)));

/**
 * Coerce any value to a small JSON-Schema subset:
 * object(properties) · array(items, maxItems) · string(enum, default, maxLength) · boolean.
 * Unknown keys are dropped, missing keys get empty values, blank list items are removed.
 */
export function coerce(schema, value) {
  if (schema.type === 'object') {
    const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return Object.fromEntries(Object.entries(schema.properties).map(([k, sub]) => [k, coerce(sub, src[k])]));
  }
  if (schema.type === 'array') {
    const list = Array.isArray(value) ? value : isBlank(value) ? [] : [value];
    return list
      .map((v) => coerce(schema.items, v))
      .filter((v) => !isBlank(v))
      .slice(0, schema.maxItems ?? Infinity);
  }
  if (schema.type === 'boolean') return value === true || value === 'true';
  let s = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  s = s.trim();
  if (schema.enum) {
    const low = s.toLowerCase();
    return schema.enum.includes(low) ? low : schema.default ?? schema.enum[0];
  }
  if (schema.maxLength && s.length > schema.maxLength) s = `${s.slice(0, schema.maxLength - 1).trimEnd()}…`;
  return s;
}

/**
 * The same schema in the strict form that grammar-constrained providers accept
 * (Anthropic structured outputs: every object closed and fully required,
 * no maxItems / maxLength). Our own coerce() enforces the limits afterwards.
 */
export function strictSchema(schema) {
  if (schema.type === 'object') {
    const properties = Object.fromEntries(Object.entries(schema.properties).map(([k, sub]) => [k, strictSchema(sub)]));
    return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
  }
  if (schema.type === 'array') return { type: 'array', items: strictSchema(schema.items) };
  return schema.enum ? { type: schema.type, enum: schema.enum } : { type: schema.type };
}
