import { cpSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
cpSync(join(root, 'src', 'renderer', 'index.html'), join(root, 'dist', 'renderer', 'index.html'));

const iconSrc = join(root, 'build', 'icon.png');
if (existsSync(iconSrc)) {
  cpSync(iconSrc, join(root, 'dist', 'renderer', 'icon.png'));
}

console.log('Assets copied.');
