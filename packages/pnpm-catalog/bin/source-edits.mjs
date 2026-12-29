import { isMap, parseAllDocuments, stringify } from 'yaml'

export function documents(source) {
  const docs = parseAllDocuments(source)
  for (const { errors } of docs) {
    if (errors.length)
      throw errors[0]
  }
  return docs
}

export function applyEdits(source, edits) {
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0]))
    source = source.slice(0, start) + value + source.slice(end)
  return source
}

function insertMappings(source, map, entries, edits, singleQuote) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  if (map?.flow) {
    const open = map.range[0] + 1
    const first = map.items[0]?.key.range[0]
    const lineStart = source.lastIndexOf('\n', first - 1) + 1
    const indent = source.slice(lineStart, first)
    if (map.items.length && lineStart > open && /^[ \t]*$/.test(indent)) {
      const step = indent.includes('\t') ? '\t' : '  '
      const lines = entries.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value, null, step)},`)
      const text = lines.flatMap(line => line.split('\n')).map(line => indent + line).join(newline)
      edits.push([lineStart, lineStart, text + newline])
    }
    else {
      const text = JSON.stringify(Object.fromEntries(entries)).slice(1, -1)
      edits.push([open, open, text + (map.items.length ? ', ' : '')])
    }
    return
  }

  const [start, end] = map?.range ?? [0, source.length]
  const lineStart = start > 0 ? source.lastIndexOf('\n', start - 1) + 1 : 0
  const indent = source.slice(lineStart, start).replace(/^\uFEFF/, '')
  const lines = stringify(Object.fromEntries(entries), { lineWidth: 0, singleQuote }).trimEnd().split('\n')
  const text = lines.map(line => indent + line).join(newline)
  if (end === 0 || source[end - 1] === '\n')
    edits.push([end, end, text + newline])
  else
    edits.push([end, end, newline + text + newline])
}

export function addMappings(source, map, additions, edits, singleQuote = null) {
  if (map && !isMap(map))
    throw new Error('Expected a YAML mapping for catalog entries')

  const entries = Object.entries(additions)
  const missing = entries.filter(([key]) => !map?.has(key))
  if (missing.length)
    insertMappings(source, map, missing, edits, singleQuote)

  // A nested block can end at the same offset as its parent. Insert the parent first.
  for (const [key, value] of entries) {
    if (map?.has(key))
      addMappings(source, map.get(key, true), value, edits, singleQuote)
  }
}
