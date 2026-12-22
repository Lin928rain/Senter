import { pack } from './bundle.ts'

if (!process.argv[2]) throw new Error('用法：node tools/pack.ts <插件目录> [输出.zip]')
const result = await pack(process.argv[2],process.argv[3])
console.log(result.name + ' v' + result.version + '  →  ' + result.path)
