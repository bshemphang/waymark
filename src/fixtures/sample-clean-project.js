// Waymark sample clean project, served from the backend resolver.
// Eight issues, zero findings, health 100 out of 100, eight clean
// issues. Fully clean work, so the demo can show the all-clear state
// next to the drift heavy sample: a project with no drift at all,
// not a project with one warning left in it. No check reads the
// current date, so these counts never age.
// Counts, checked against src/core/drift.js:
//   high 0, medium 0, low 0. Clean: all 8 issues.

module.exports = {
  key: 'CLEAN',
  graphAttempted: true,
  people: {
    'user-active': { displayName: 'Asha', active: true },
  },
  issues: [
    {
      key: 'CLN-1',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-2',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-3',
      status: 'Done',
      statusCategory: 'done',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-4',
      status: 'To Do',
      statusCategory: 'new',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-5',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-02T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-6',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-7',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
    {
      key: 'CLN-8',
      status: 'In Review',
      statusCategory: 'indeterminate',
      assigneeAccountId: 'user-active',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-29T09:00:00.000Z',
      dueDate: '2026-12-15T09:00:00.000Z',
      lastCommentAt: '2026-11-29T09:00:00.000Z',
      onTrack: true,
      hasEvidence: true,
    },
  ],
  links: {
    'CLN-2': [
      {
        type: 'decision-page',
        id: 'page-2',
        page: {
          title: 'Release plan',
          updatedAt: '2026-11-20T09:00:00.000Z',
          author: 'Maya',
          versionNumber: 3,
          url: 'https://example.test/page-2',
        },
      },
    ],
    'CLN-3': [
      {
        type: 'pull-request',
        id: 'pr-2',
        pr: { title: 'Ship clean release', url: 'https://example.test/pr-2', status: 'MERGED', author: 'Asha' },
      },
      {
        type: 'deployment',
        id: 'dep-1',
        deployment: { title: 'Production deploy 42', url: 'https://example.test/dep-1', state: 'SUCCESSFUL', environment: 'Production' },
      },
    ],
    'CLN-7': [
      {
        type: 'goal',
        id: 'goal-7',
        goal: {
          title: 'Ship clean release',
          status: 'on-track',
          updatedAt: '2026-11-20T09:00:00.000Z',
          url: 'https://example.test/goal-7',
        },
      },
    ],
    'CLN-8': [
      {
        type: 'pull-request',
        id: 'pr-3',
        pr: { title: 'Polish release notes', url: 'https://example.test/pr-3', status: 'OPEN', author: 'Asha' },
      },
    ],
  },
};
