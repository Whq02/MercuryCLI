import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b }
const i32 = value => { const b = Buffer.alloc(4); b.writeInt32LE(value); return b }
const f32 = value => { const b = Buffer.alloc(4); b.writeFloatLE(value); return b }
const u64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b }
const text = value => { const bytes = Buffer.from(value, 'utf8'); return Buffer.concat([u64(bytes.length), bytes]) }
const numberType = values => values.some(value => !Number.isInteger(value)) ? 6 : values.some(value => value < 0) ? 5 : values.some(value => value > 0xffffffff) ? 10 : 4
const numberBytes = (type, value) => type === 6 ? f32(value) : type === 5 ? i32(value) : type === 10 ? u64(value) : u32(value)

function valueBytes(value) {
  if (Array.isArray(value)) {
    if (value.every(item => typeof item === 'boolean')) return Buffer.concat([u32(9), u32(7), u64(value.length), ...value.map(item => Buffer.from([item ? 1 : 0]))])
    if (value.every(item => typeof item === 'number')) { const type = numberType(value); return Buffer.concat([u32(9), u32(type), u64(value.length), ...value.map(item => numberBytes(type, item))]) }
    return Buffer.concat([u32(9), u32(8), u64(value.length), ...value.map(item => text(String(item)))])
  }
  if (typeof value === 'boolean') return Buffer.concat([u32(7), Buffer.from([value ? 1 : 0])])
  if (typeof value === 'number') { const type = numberType([value]); return Buffer.concat([u32(type), numberBytes(type, value)]) }
  return Buffer.concat([u32(8), text(String(value))])
}

export function ggufBytes({ kv, tensors }) {
  const parts = [Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(Object.keys(kv).length)]
  for (const [key, value] of Object.entries(kv)) parts.push(text(key), valueBytes(value))
  for (const [name, type, ...dims] of tensors) parts.push(text(name), u32(dims.length), ...dims.map(u64), u32(type), u64(0))
  const header = Buffer.concat(parts)
  return Buffer.concat([header, Buffer.alloc((32 - (header.length % 32)) % 32)])
}

export const qwen4Header = JSON.parse(readFileSync(join(import.meta.dir, 'qwen4-header.json'), 'utf8'))
export const qwen4DraftHead = { kv: qwen4Header.shards[0].kv, tensors: qwen4Header.shards[0].tensors.filter(([name]) => name === 'token_embd.weight' || name === 'output.weight' || name.startsWith('blk.40.')) }

export function plainModelHeader({ architecture, window, layers, embedding, vocab, kvHeads, ffn }) {
  const kv = { 'general.architecture': architecture, 'general.name': architecture, [architecture + '.block_count']: layers, [architecture + '.context_length']: window, [architecture + '.embedding_length']: embedding, [architecture + '.attention.head_count']: 32, [architecture + '.attention.head_count_kv']: kvHeads, [architecture + '.attention.key_length']: 128, [architecture + '.attention.value_length']: 128, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.ggml.pre': 'llama-bpe' }
  const tensors = [['token_embd.weight', 12, embedding, vocab], ['output.weight', 14, embedding, vocab], ['output_norm.weight', 0, embedding]]
  for (let layer = 0; layer < layers; layer++) tensors.push([`blk.${layer}.attn_q.weight`, 12, embedding, embedding], [`blk.${layer}.attn_k.weight`, 12, embedding, kvHeads * 128], [`blk.${layer}.attn_v.weight`, 12, embedding, kvHeads * 128], [`blk.${layer}.attn_output.weight`, 12, embedding, embedding], [`blk.${layer}.ffn_up.weight`, 12, embedding, ffn], [`blk.${layer}.ffn_gate.weight`, 12, embedding, ffn], [`blk.${layer}.ffn_down.weight`, 14, ffn, embedding], [`blk.${layer}.attn_norm.weight`, 0, embedding], [`blk.${layer}.ffn_norm.weight`, 0, embedding])
  return { kv, tensors }
}
