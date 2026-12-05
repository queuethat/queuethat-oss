import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('the Xcode marketing version matches the version the web bundle reports', () => {
  const { version } = JSON.parse(readFileSync('apps/ios/package.json', 'utf8')) as {
    version: string;
  };
  const project = readFileSync('apps/ios/ios/App/App.xcodeproj/project.pbxproj', 'utf8');
  const marketing = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]);
  expect(marketing.length).toBeGreaterThan(0);
  expect(new Set(marketing)).toEqual(new Set([version]));
});
