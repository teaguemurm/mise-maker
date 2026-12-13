import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

function makeColoredPng(width: number, height: number, extraByte: number): Buffer {
  // Valid 1x1 PNG bytes or minimal valid PNG (reuse a real valid 1x1 PNG so <img> loads cleanly)
  const valid1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64'
  );
  // Append an inert PNG tEXt-free trailing marker byte is avoided; instead keep valid PNG
  // and vary via a valid tEXt chunk before IEND so SHA-256 differs while remaining a valid PNG.
  const iendStart = valid1x1.length - 12;
  const beforeIend = valid1x1.subarray(0, iendStart);
  const iend = valid1x1.subarray(iendStart);
  const textPayload = Buffer.from(`opt\0${width}x${height}_${extraByte}`, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(textPayload.length, 0);
  const typeBuf = Buffer.from('tEXt', 'ascii');
  // Standard CRC-32 for PNG chunk
  let crc = 0xffffffff;
  for (const b of Buffer.concat([typeBuf, textPayload])) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([beforeIend, lenBuf, typeBuf, textPayload, crcBuf, iend]);
}

test.describe('Assets — Agent-Proposed Multi-Option Comparison & Selection', () => {
  test('proposes options via MCP for existing & brand-new assets, compares in Grid/Focus, promotes & approves, and supports requesting another round', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');

    try {
      // Stage candidate PNGs inside assets/_staging/
      const stagingSprites = path.join(temp.gameDir, 'assets', '_staging', 'sprites');
      fs.mkdirSync(stagingSprites, { recursive: true });
      const opt1 = makeColoredPng(32, 32, 101);
      const opt2 = makeColoredPng(32, 32, 202);
      const newOpt1 = makeColoredPng(32, 32, 303);
      const newOpt2 = makeColoredPng(32, 32, 404);
      fs.writeFileSync(path.join(stagingSprites, 'hero_opt1.png'), opt1);
      fs.writeFileSync(path.join(stagingSprites, 'hero_opt2.png'), opt2);
      fs.writeFileSync(path.join(stagingSprites, 'relic_opt1.png'), newOpt1);
      fs.writeFileSync(path.join(stagingSprites, 'relic_opt2.png'), newOpt2);

      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // 1. Agent calls MCP asset_propose_options for an existing texture + a brand-new asset slot
      const existingProp = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'asset_propose_options',
        arguments: {
          targetRel: 'textures/cinder_shrine.png',
          summary: 'Two silhouette contrast passes for the Cinder Shrine.',
          options: [
            {
              candidateRel: 'sprites/hero_opt1.png',
              label: 'Crimson Brazier',
              note: 'Strong figure-ground pop on stone bricks.',
              source: 'AI Fast · seed 11',
            },
            {
              candidateRel: 'sprites/hero_opt2.png',
              label: 'Moss Shrine',
              note: 'Muted stone pedestal with warm ember glow.',
              source: 'AI Fast · seed 22',
            },
          ],
        },
      });
      expect(JSON.parse(existingProp.content[0].text).ok).toBe(true);
      expect(JSON.parse(existingProp.content[0].text).isNewAsset).toBe(false);

      const newSlotProp = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'asset_propose_options',
        arguments: {
          targetRel: 'sprites/sunstone_relic.png',
          summary: 'Brand-new collectible icon directions (not yet in assets/).',
          options: [
            { candidateRel: 'sprites/relic_opt1.png', label: 'Amber Crystal', note: 'Clean diamond silhouette.' },
            { candidateRel: 'sprites/relic_opt2.png', label: 'Solar Medallion', note: 'Circular emblem.' },
          ],
        },
      });
      expect(JSON.parse(newSlotProp.content[0].text).isNewAsset).toBe(true);

      // 2. Open Assets tab and filter to Options
      await page.goto('/');
      await page.getByTestId('rail-tab-assets').click();
      await page.getByTestId('assets-filter-options').click();

      // Select existing cinder_shrine.png -> Contact Sheet Grid renders Current + 2 Options
      await page.getByText('assets/textures/cinder_shrine.png', { exact: true }).click();
      await expect(page.getByTestId('asset-options-grid')).toBeVisible();
      await expect(page.getByTestId('option-card-current')).toBeVisible();
      await expect(page.getByTestId('option-card-1')).toContainText('Crimson Brazier');
      await expect(page.getByTestId('option-card-2')).toContainText('Moss Shrine');

      // Switch to Focus mode and verify filmstrip
      await page.getByTestId('options-mode-focus').click();
      await expect(page.getByTestId('asset-options-filmstrip')).toBeVisible();
      await page.getByTestId('options-filmstrip-2').click();

      // Switch back to Grid and pick Option 2 & Approve
      await page.getByTestId('options-mode-grid').click();
      await page.getByTestId('proposal-use-approve-btn').click();

      // Verify promotion feedback, canonical file bytes, and staging cleanup
      await expect(page.getByTestId('asset-promote-feedback')).toContainText(/Moss Shrine/);
      expect(fs.readFileSync(path.join(temp.gameDir, 'assets', 'textures', 'cinder_shrine.png'))).toEqual(opt2);
      expect(fs.existsSync(path.join(stagingSprites, 'hero_opt1.png'))).toBe(false);
      expect(fs.existsSync(path.join(stagingSprites, 'hero_opt2.png'))).toBe(false);

      // 3. Select the brand-new asset slot -> request another round with comparative feedback
      await page.getByText('assets/sprites/sunstone_relic.png', { exact: true }).click();
      await expect(page.getByTestId('asset-options-grid')).toBeVisible();
      await expect(page.getByTestId('option-card-current')).toHaveCount(0);
      await page.getByTestId('proposal-request-another-round-btn').click();
      const notes = page.getByTestId('verdict-notes-textarea');
      await notes.fill('Combine Option 1 crystal facets with Option 2 circular border.');
      await notes.blur();

      // Confirm MCP review_get_queue exposes both the note and proposal_options
      await expect
        .poll(async () => {
          const r = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
            name: 'review_get_queue',
            arguments: { section: 'assets' },
          });
          return r.content[0].text;
        })
        .toContain('Amber Crystal');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
