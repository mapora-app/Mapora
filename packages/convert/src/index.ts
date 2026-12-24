/**
 * @mapora/convert - importers and exporters.
 *
 * Apache-2.0 and part of the interop surface. `.mmap` is import-only by
 * decision: see ADR-0016.
 */
export {
  describeFidelity,
  importMmap,
  type FeatureCount,
  type FidelityReport,
  type ImportOptions,
  type ImportResult,
} from './mmap.ts';

// A map as an outline other tools read. Lossy by nature: tree, names, notes, tasks, links.
export { toMarkdown, toOpml } from './outline-export.ts';

// A map as an Excel workbook: an outline sheet and a Gantt sheet.
export { toXlsx, type XlsxOptions } from './xlsx.ts';

// A map as a Word document: headings by depth, notes, tasks, pictures.
export { toDocx, type DocxPicture } from './docx.ts';

// Another system's work as a branch of the map, brought up to date each sync. ADR-0027.
export {
  MIRROR_EXT,
  mirrorOperations,
  type MirrorItem,
  type MirrorOptions,
  type MirrorPlan,
  type MirrorReport,
  type MirrorSource,
} from './mirror.ts';
export {
  GITHUB_ISSUES_QUERY,
  GITHUB_PULLS_QUERY,
  GITHUB_REPO_QUERY,
  githubSource,
  type GithubData,
  type GithubIssue,
  type GithubMilestone,
  type GithubPull,
} from './github.ts';
export {
  LINEAR_ISSUES_QUERY,
  linearSource,
  type LinearIssue,
  type LinearProject,
} from './linear.ts';
