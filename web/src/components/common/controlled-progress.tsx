'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Progress } from '@/components/ui/progress'

interface Props {
  value: number // 0..100
  onChange: (v: number) => void // 实时变化（拖动/点击）
  onCancel?: () => void
  onChangeEnd?: (v: number) => void // 释放时回调
  disabled?: boolean
  step?: number // 键盘步进（百分比）
  className?: string
  onIsDraggingChange?: (isDragging: boolean) => void
  ariaLabel?: string // 读屏朗读的名称，如「播放进度」
  ariaValueText?: string // 读屏朗读的当前值，如「01:23 / 03:45」
  marks?: { start: number, end: number }[] // 在进度条上标出的区间（百分比 0..100），如歌曲的副歌片段
  markClassName?: string
}

export function ProgressControl({
  value,
  onChange,
  onCancel,
  onChangeEnd,
  disabled = false,
  step = 1,
  className = '',
  onIsDraggingChange,
  ariaLabel,
  ariaValueText,
  marks,
  markClassName = 'bg-white/35',
}: Props) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)
  const startXRef = useRef<number | null>(null)
  const pointerIdRef = useRef<number | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const [local, setLocal] = useState<number | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  const THRESHOLD_PX = 5 // 超过多少像素才认为是拖动

  useEffect(() => {
    if (onIsDraggingChange) {
      onIsDraggingChange(isDragging)
    }
  }, [isDragging, onIsDraggingChange])

  const clientXToPercent = useCallback((clientX: number) => {
    const el = trackRef.current
    if (!el)
      return 0
    const rect = el.getBoundingClientRect()
    const p = (clientX - rect.left) / rect.width
    return Math.max(0, Math.min(1, p))
  }, [])

  const pending = useRef(0)
  const reset = useCallback(() => {
    if (rafIdRef.current != null)
      cancelAnimationFrame(rafIdRef.current)
    rafIdRef.current = null
    draggingRef.current = false
    startXRef.current = null
    pointerIdRef.current = null
    setLocal(null)
    setIsDragging(false)
  }, [])

  const cancel = useCallback(() => {
    if (pointerIdRef.current == null)
      return
    reset()
    onCancel?.()
  }, [reset, onCancel])

  useEffect(() => {
    if (disabled)
      cancel()
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [cancel, disabled])

  useEffect(() => () => {
    if (rafIdRef.current != null)
      cancelAnimationFrame(rafIdRef.current)
  }, [])

  function position(e: React.PointerEvent) {
    return Math.round(clientXToPercent(e.clientX) * 10000) / 100
  }

  function handlePointerDown(e: React.PointerEvent) {
    if (disabled || pointerIdRef.current != null || e.button !== 0)
      return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointerIdRef.current = e.pointerId
    startXRef.current = e.clientX
    setLocal(position(e))
  }

  function move(e: React.PointerEvent) {
    if (e.pointerId !== pointerIdRef.current || startXRef.current == null)
      return
    if (!draggingRef.current && Math.abs(e.clientX - startXRef.current) < THRESHOLD_PX)
      return
    draggingRef.current = true
    setIsDragging(true)
    pending.current = position(e)
    rafIdRef.current ??= requestAnimationFrame(() => {
      rafIdRef.current = null
      setLocal(pending.current)
      onChange(pending.current)
    })
  }

  function finish(e: React.PointerEvent) {
    if (e.pointerId !== pointerIdRef.current)
      return
    if (e.type !== 'pointerup') {
      cancel()
      return
    }
    const v = position(e)
    reset()
    onChange(v)
    onChangeEnd?.(v)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled)
      return
    if (e.key === 'Escape') {
      cancel()
      return
    }
    let next = value
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = Math.max(0, value - step)
      e.preventDefault()
    }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = Math.min(100, value + step)
      e.preventDefault()
    }
    else if (e.key === 'Home') {
      next = 0
      e.preventDefault()
    }
    else if (e.key === 'End') {
      next = 100
      e.preventDefault()
    }
    else {
      return
    }
    onChange(next)
    onChangeEnd?.(next)
  }

  const display = local ?? value
  const percent = Math.max(0, Math.min(100, Number(display) || 0))

  return (
    <div className={`w-full ${className}`}>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-label={ariaLabel}
        aria-valuetext={ariaValueText}
        onPointerDown={handlePointerDown}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={finish}
        onPointerCancel={finish}
        aria-disabled={disabled}
        onKeyDown={handleKeyDown}
        // 轨道只有 8px 高：用透明伪元素把按下区域上下各扩 8px（共 24px，WCAG 2.2 最小目标尺寸），视觉不变；
        // 位置换算只用横坐标（clientXToPercent），不受影响。不再扩大：再大会盖住紧挨着的时间与按钮
        className={`relative touch-none select-none before:absolute before:inset-x-0 before:-inset-y-2 ${disabled ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
      >
        <Progress value={percent} aria-hidden="true" />
        {marks?.map(mark => (
          <span
            key={`${mark.start}-${mark.end}`}
            aria-hidden
            className={`pointer-events-none absolute inset-y-0 rounded-full ${markClassName}`}
            style={{ left: `${mark.start}%`, width: `${Math.max(0, mark.end - mark.start)}%` }}
          />
        ))}
      </div>
    </div>
  )
}
