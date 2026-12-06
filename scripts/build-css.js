'use strict';

const fs = require('fs');
const path = require('path');
const less = require('less');

const rootDir = path.resolve(__dirname, '..');
const srcPath = path.join(rootDir, 'src', 'less', 'main.less');
const outDir = path.join(rootDir, 'app', 'visual', 'css');
const outPath = path.join(outDir, 'main.css');

async function buildCss() {
    const srcContent = fs.readFileSync(srcPath, 'utf8');
    const result = await less.render(srcContent, {
        filename: path.join(rootDir, 'scripts', 'virtual.less'),
        paths: [path.join(rootDir, 'scripts'), path.join(rootDir, 'src', 'less')]
    });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(outPath, result.css, 'utf8');
    console.log('Compiled LESS -> ' + path.relative(rootDir, outPath));
}

buildCss().catch(function (err) {
    console.error('LESS compilation failed:', err);
    process.exit(1);
});
