import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Extension } from '@tiptap/react'

/** 远端变化的范围（新文档中的位置），覆盖一个或多个顶层块 */
export interface RemoteChangeRange {
  from: number
  to: number
}

/**
 * 只读观看时远端（外部 AI 工具、其他设备）写入的内容：
 * 同步事务带上 REMOTE_SYNC_META，编辑器不把它当作本地修改（不标记未保存、不触发自动保存）；
 * 通过 remoteChangePluginKey 传入变化范围，范围内的顶层块短暂高亮（样式见 editor-content.scss）
 */
export const REMOTE_SYNC_META = 'remoteSync'

export const remoteChangePluginKey = new PluginKey<number[]>('remoteChange')

function blockPositions(doc: PMNode, ranges: RemoteChangeRange[]) {
  const positions: number[] = []
  for (const { from, to } of ranges) {
    doc.nodesBetween(from, to, (_, pos) => {
      positions.push(pos)
      return false
    })
  }
  return positions
}

// 高亮层与 ProseMirror 平级，避免覆盖主题样式或占用正文节点的伪元素。
function showHighlights(view: EditorView, positions: number[]) {
  const layer = view.dom.ownerDocument.createElement('div')
  layer.className = 'neo-remote-highlight'
  layer.setAttribute('aria-hidden', 'true')
  view.dom.after(layer)

  const markers = positions.flatMap((pos) => {
    const block = view.nodeDOM(pos)
    if (!(block instanceof Element))
      return []
    const marker = layer.ownerDocument.createElement('div')
    layer.append(marker)
    return [{ block, marker }]
  })

  function layout() {
    const origin = layer.getBoundingClientRect()
    const rects = markers.map(({ block }) => block.getBoundingClientRect())
    markers.forEach(({ marker }, i) => {
      const rect = rects[i]
      marker.style.top = `${rect.top - origin.top}px`
      marker.style.left = `${rect.left - origin.left}px`
      marker.style.width = `${rect.width}px`
      marker.style.height = `${rect.height}px`
    })
  }

  layout()
  const observer = new ResizeObserver(layout)
  observer.observe(view.dom)
  markers.forEach(({ block }) => observer.observe(block))
  const timer = setTimeout(() => {
    view.dispatch(view.state.tr.setMeta(remoteChangePluginKey, []).setMeta('addToHistory', false))
  }, 4000)

  return () => {
    clearTimeout(timer)
    observer.disconnect()
    layer.remove()
  }
}

export const RemoteChangeHighlight = Extension.create({
  name: 'remoteChangeHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin<number[]>({
        key: remoteChangePluginKey,
        state: {
          init: () => [],
          apply(tr, positions) {
            const ranges = tr.getMeta(remoteChangePluginKey) as RemoteChangeRange[] | undefined
            if (ranges)
              return blockPositions(tr.doc, ranges)
            // 本地编辑后旧位置不再有效，立即撤掉提示。
            return tr.docChanged && positions.length ? [] : positions
          },
        },
        view() {
          let clear: (() => void) | undefined
          return {
            update(view, prev) {
              const positions = remoteChangePluginKey.getState(view.state)
              if (positions === remoteChangePluginKey.getState(prev))
                return
              clear?.()
              clear = positions?.length ? showHighlights(view, positions) : undefined
            },
            destroy: () => clear?.(),
          }
        },
      }),
    ]
  },
})
