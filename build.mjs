import { rmSync, mkdirSync, cpSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist'); cpSync('src', 'dist', { recursive: true }); console.log('built dist');
