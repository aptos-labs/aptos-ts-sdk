// Types for the helpers that `packages/ts-sdk/tests/unit/prepareRelease.test.ts` imports.

export type Bump = "major" | "minor" | "patch";

export function isPlainSemver(version: string): boolean;
export function computeNextVersion(current: string, bump: Bump): string;
export function isStrictlyGreater(next: string, current: string): boolean;
export function getUnreleasedSection(changelogText: string): string;
export function hasUnreleasedContent(changelogText: string): boolean;
export function stampChangelog(changelogText: string, version: string, dateStr: string): string;
export function setPackageVersion(pkgJsonText: string, version: string): string;
export function parseArgs(argv: string[]): { pkg: string; bump?: string; version?: string };
