import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [bundleId, outputRoot] = process.argv.slice(2);
const repository = process.env.GITHUB_REPOSITORY;

if (!bundleId || !outputRoot || !repository || !process.env.INKME_OTA_PRIVATE_KEY) {
  throw new Error('Parametri OTA mancanti. Verificare bundle ID, repository e secret INKME_OTA_PRIVATE_KEY.');
}

const privateKey = createPrivateKey(process.env.INKME_OTA_PRIVATE_KEY);
const publicKey = createPublicKey(privateKey);

for (const app of ['client', 'studio']) {
  const appDirectory = join(outputRoot, app);
  const zipPath = join(appDirectory, `${bundleId}.zip`);
  const zip = readFileSync(zipPath);
  const checksum = createHash('sha256').update(zip).digest('hex');
  const signature = sign('RSA-SHA256', zip, privateKey).toString('base64');

  if (!verify('RSA-SHA256', zip, publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error(`Firma OTA non verificata per ${app}.`);
  }

  const manifest = {
    app,
    bundleId,
    url: `https://raw.githubusercontent.com/${repository}/ota/${app}/${bundleId}.zip`,
    checksum,
    signature,
    createdAt: new Date().toISOString()
  };

  writeFileSync(join(appDirectory, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Bundle OTA firmato e verificato: ${app} (${bundleId})`);
}
