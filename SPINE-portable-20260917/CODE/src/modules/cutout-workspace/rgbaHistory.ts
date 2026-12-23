type Patch = { indices: Uint32Array; before: Uint8ClampedArray; after: Uint8ClampedArray; label: string; bytes: number }
/** Local changed-pixel patches, never a second image-sized snapshot per history entry. */
export class RgbaHistory {
  private past: Patch[] = []
  private future: Patch[] = []
  constructor(readonly budget = 32 * 1024 * 1024) {}
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
  get bytes() { return [...this.past, ...this.future].reduce((n, p) => n + p.bytes, 0) }
  clear() { this.past = []; this.future = [] }
  record(before: Uint8ClampedArray, after: Uint8ClampedArray, label: string): boolean {
    if (before.length !== after.length) throw new Error('历史像素尺寸不一致')
    let count = 0
    for (let i = 0; i < before.length; i += 4) if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2] || before[i + 3] !== after[i + 3]) count++
    if (!count) return false
    const bytes = count * 12
    if (bytes > this.budget) throw new Error('此次修改超过 32 MiB 撤销预算，请缩小选区后操作')
    const patch: Patch = { indices: new Uint32Array(count), before: new Uint8ClampedArray(count * 4), after: new Uint8ClampedArray(count * 4), label, bytes }
    for (let i = 0, p = 0; i < before.length; i += 4) if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2] || before[i + 3] !== after[i + 3]) {
      patch.indices[p] = i; patch.before.set(before.subarray(i, i + 4), p * 4); patch.after.set(after.subarray(i, i + 4), p * 4); p++
    }
    this.future = []
    while (this.past.length && this.bytes + bytes > this.budget) this.past.shift()
    this.past.push(patch)
    return true
  }
  undo(rgba: Uint8ClampedArray): Uint8ClampedArray { return this.apply(rgba, this.past, this.future, 'before') }
  redo(rgba: Uint8ClampedArray): Uint8ClampedArray { return this.apply(rgba, this.future, this.past, 'after') }
  private apply(rgba: Uint8ClampedArray, from: Patch[], to: Patch[], side: 'before' | 'after') {
    const patch = from.pop()
    if (!patch) return rgba
    const result = rgba.slice()
    for (let p = 0; p < patch.indices.length; p++) result.set(patch[side].subarray(p * 4, p * 4 + 4), patch.indices[p])
    to.push(patch)
    return result
  }
}
