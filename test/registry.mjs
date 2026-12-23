import { resolve } from 'node:path'

// One group per DSH workspace. Titles are intentionally identical.
export function registry(...groups) {
  const entries = groups.map((sessionIds, i) => ({
    id: 'workspace-' + i, path: resolve('project-' + i), title: 'Lab', sessionIds
  }))
  return {
    list: () => entries.slice(),
    get: id => entries.find(w => w.id === id),
    resolveByPath: async path => entries.find(w => w.path === path),
    remove: id => entries.splice(entries.findIndex(w => w.id === id), 1)
  }
}
