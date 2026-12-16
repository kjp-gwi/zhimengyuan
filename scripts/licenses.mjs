import fs from 'node:fs';
import path from 'node:path';
const report = [];
const notices = [];
for (const root of ['.', 'frontend']) {
  const lock = JSON.parse(fs.readFileSync(path.join(root,'package-lock.json')));
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue;
    const dir = path.join(root,key);
    if (!fs.existsSync(dir) && entry.optional) continue;
    const {name,version,license} = JSON.parse(fs.readFileSync(path.join(dir,'package.json')));
    if (entry.version !== version || !license) throw Error('Check ' + dir);
    report.push({root,name,version,license,dev:!!entry.dev});
    if (!entry.dev) {
      const file = fs.readdirSync(dir).find(s=>/^licen[cs]e(\.|$)/i.test(s));
      if (!file) throw Error('Missing license for '+dir);
      notices.push(name+' '+version+' ('+license+')\n'+fs.readFileSync(path.join(dir,file),'utf8').trim());
    }
  }
}
fs.writeFileSync('licenses/npm.txt', notices.join('\n\n-----\n\n')+'\n');
fs.writeFileSync('licenses/installed.json', JSON.stringify(report,null,2)+'\n');
console.log(report.length,'installed packages,', notices.length,'non-dev notices');
