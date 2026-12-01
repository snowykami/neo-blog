import { describe, expect, it } from 'vitest'
import { TargetType } from '@/models/types'
import { getNotificationTargetHref } from './notification-format'

describe('getNotificationTargetHref', () => {
  it('routes comment.liked to the liked comment via targetId', () => {
    expect(getNotificationTargetHref({
      type: 'comment.liked',
      aggregateCount: 2,
      subjectType: 'post',
      subjectId: 12,
      subjectSlug: 'hello-world',
      targetType: TargetType.Comment,
      targetId: 88,
      commentId: 0,
    })).toBe('/p/hello-world?comment=88')
  })

  it('routes comment.replied to the new reply commentId instead of parent targetId', () => {
    expect(getNotificationTargetHref({
      type: 'comment.replied',
      aggregateCount: 1,
      subjectType: 'post',
      subjectId: 12,
      subjectSlug: 'hello-world',
      targetType: TargetType.Comment,
      targetId: 10,
      commentId: 256,
    })).toBe('/p/hello-world?comment=256')
  })

  it('routes comment.created, comment.mentioned, comment.thread_replied, and post.liked accurately', () => {
    expect(getNotificationTargetHref({
      type: 'comment.created',
      aggregateCount: 1,
      subjectType: 'post',
      subjectId: 12,
      subjectSlug: 'hello-world',
      targetType: TargetType.Post,
      targetId: 12,
      commentId: 34,
    })).toBe('/p/hello-world?comment=34')

    expect(getNotificationTargetHref({
      type: 'comment.mentioned',
      aggregateCount: 1,
      subjectType: 'page',
      subjectId: 5,
      subjectSlug: 'about',
      targetType: TargetType.Comment,
      targetId: 77,
      commentId: 77,
    })).toBe('/page/about?comment=77')

    expect(getNotificationTargetHref({
      type: 'comment.thread_replied',
      aggregateCount: 3,
      subjectType: 'post',
      subjectId: 12,
      subjectSlug: 'hello-world',
      targetType: TargetType.Comment,
      targetId: 10,
      commentId: 10,
    })).toBe('/p/hello-world?comment=10')

    expect(getNotificationTargetHref({
      type: 'post.liked',
      aggregateCount: 4,
      subjectType: 'post',
      subjectId: 12,
      subjectSlug: 'hello-world',
      targetType: TargetType.Post,
      targetId: 12,
      commentId: 0,
    })).toBe('/p/hello-world')
  })
})
