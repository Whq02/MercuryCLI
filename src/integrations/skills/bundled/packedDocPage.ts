export const isPackedDocPage = (path: string): boolean => path === 'README.md' || /^docs\/[^/]+\.md$/.test(path)
