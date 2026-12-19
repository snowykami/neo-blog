import { describe, expect, it } from 'vitest'
import { ParticleEmissionBudget } from './stage-particles'

describe('装饰粒子发射量', () => {
  it('持续慢帧时逐档降低，稳定后逐档恢复', () => {
    const budget = new ParticleEmissionBudget()
    const frames = (count: number, ms: number) => {
      for (let i = 1; i < count; i++)
        budget.sample(ms, true)
      return budget.sample(ms, true)
    }
    expect(frames(12, 50)).toBe(1)
    expect(frames(1, 50)).toBe(0.65)
    expect(frames(13, 50)).toBe(0.35)
    expect(frames(224, 20)).toBe(0.35)
    expect(frames(1, 20)).toBe(0.65)
    expect(frames(225, 20)).toBe(1)
  })

  it('暂停、后台长间隔与零星卡顿不会累积成持续慢帧', () => {
    const budget = new ParticleEmissionBudget()
    for (let i = 0; i < 30; i++) {
      expect(budget.sample(200, true)).toBe(1)
      expect(budget.sample(500, true)).toBe(1)
      expect(budget.sample(200, true)).toBe(1)
      expect(budget.sample(80, false)).toBe(1)
      expect(budget.sample(32, true)).toBe(1)
      budget.sample(16, true)
      budget.sample(16, true)
    }
  })
})
