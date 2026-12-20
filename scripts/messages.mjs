// The messages this app owns, read out of the source that asks for them.
//
// The locale generator writes these to disk, and a test asserts the shipped
// dictionaries hold exactly this set. Both read it from here on purpose: while
// the generator was the only thing that knew the real list, twenty messages
// sat in the UI with no dictionary entry at all, falling back to English in
// all twenty-three other languages, and every test stayed green because they
// only ever compared the languages against each other.
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Resolved against the repository, so the answer does not depend on the cwd. */
export const at = (relative) => path.join(repo, relative);
const read = (relative) => fs.readFileSync(at(relative), 'utf8');
const parse = (relative, kind) =>
  ts.createSourceFile(relative, read(relative), ts.ScriptTarget.Latest, true, kind);

/**
 * Maps English source text to its Chinese translation, or to '' for messages
 * the code states without one (thrown errors, catalog entries), which the
 * generator then seeds from the website's dictionaries.
 */
export function ownedMessages() {
  const pairs = {};

  // Every L("english", "中文") in the renderer.
  const sf = parse('src/renderer/main.tsx', ts.ScriptKind.TSX);
  (function visit(n) {
    if (ts.isCallExpression(n) && n.expression.getText(sf) === 'L' && n.arguments.every(a => ts.isStringLiteral(a)))
      pairs[n.arguments[0].text] = n.arguments[1]?.text || n.arguments[0].text;
    ts.forEachChild(n, visit);
  })(sf);

  // Messages no L() call can express: native menus, and anything carrying a
  // {placeholder}, since those calls pass a values object and not two literals.
  Object.assign(pairs,{
'Page {page} · “{name}”: caption reduced from {from} pt to {size} pt to fit the label.':'第 {page} 页 · “{name}”：说明从 {from} pt 缩小到 {size} pt，以放进标签。',
'Page {page} · “{name}”: still too long at {size} pt, so only the lines that fit are printed, ending in “…”. Shorten it or choose a taller label.':'第 {page} 页 · “{name}”：缩到 {size} pt 仍放不下，只印出放得下的几行，以“…”结尾。可缩短说明或换更高的标签。',
'And {count} more.':'另有 {count} 个。',
'Preparing pages…':'正在准备页面…','Exporting batch':'正在批量导出',
'Design':'设计条码','Batch data':'批量数据','Labels & print':'标签与打印','Project library':'项目库','Read a barcode':'识别条码',
'Language':'语言','Language follows your system on first launch.':'首次启动时按系统语言选择。','Search languages':'搜索语言',
'Close':'关闭','Zoom out':'缩小','Zoom in':'放大','Select visible rows':'选择当前可见行','Select row {number}':'选择第 {number} 行','Data row {number}':'第 {number} 行数据','Name row {number}':'第 {number} 行名称','Copies row {number}':'第 {number} 行份数','Format row {number}':'第 {number} 行格式','Batch export format':'批量导出格式','Label preset':'标签预设','Dismiss error':'关闭错误提示',
'A4 · 21 labels':'A4 · 21 个标签','A4 · 24 labels':'A4 · 24 个标签','US Letter · 30 labels':'US Letter · 30 个标签','Thermal · 100 × 150 mm':'热敏 · 100 × 150 mm','Thermal · 50 × 30 mm':'热敏 · 50 × 30 mm',
'File':'文件','Edit':'编辑','View':'视图','New project':'新建项目','Open project…':'打开项目…','Save project…':'保存项目…','Import data…':'导入数据…','Print labels…':'打印标签…','BarcodeMate project':'BarcodeMate 项目','Excel / CSV / TSV / text':'Excel / CSV / TSV / 文本','Cut':'剪切','Copy':'复制','Paste':'粘贴','Select all':'全选','Actual size':'实际尺寸','Zoom in':'放大','Zoom out':'缩小','Toggle full screen':'切换全屏','Quit BarcodeMate':'退出 BarcodeMate','Hide BarcodeMate':'隐藏 BarcodeMate',
'Untitled project':'未命名项目','Inventory label':'库存标签',
'Enter {short} digits, or {full} with a check digit.':'请输入 {short} 位数字，或包含校验位的 {full} 位数字。','Check digit should be {digit}.':'校验位应为 {digit}。','Module width aligned to {dots} printer dots ({width} mm).':'模块宽度已对齐到 {dots} 个打印点（{width} mm）。','Row {number}: {message}':'第 {number} 行：{message}','Row {number}: quantity must be an integer from 1 to 10,000.':'第 {number} 行：份数必须是 1 到 10,000 的整数。',
'“{name}” is {need} mm wide, but a {label} mm wide label has room for {room} mm. Lower Module width to make the barcode narrower, or set a larger Label width.':'“{name}”宽 {need} mm，但 {label} mm 宽的标签只放得下 {room} mm。请调小模块宽度让条码变窄，或调大标签宽度。',
'“{name}” is {need} mm wide, but a {label} mm wide label has room for {room} mm. Lower Bar height to make the barcode narrower, or set a larger Label width.':'“{name}”宽 {need} mm，但 {label} mm 宽的标签只放得下 {room} mm。请调小条高让条码变窄，或调大标签宽度。',
'“{name}” is {need} mm tall, but a {label} mm tall label has room for {room} mm. Lower Bar height to make the barcode shorter, or set a larger Label height.':'“{name}”高 {need} mm，但 {label} mm 高的标签只放得下 {room} mm。请调小条高让条码变矮，或调大标签高度。',
'“{name}” is {need} mm tall, but a {label} mm tall label has room for {room} mm. Lower Module width to make the barcode shorter, or set a larger Label height.':'“{name}”高 {need} mm，但 {label} mm 高的标签只放得下 {room} mm。请调小模块宽度让条码变矮，或调大标签高度。',
'“{name}” is {width} × {height} mm, but a {labelWidth} × {labelHeight} mm label has room for {roomWidth} × {roomHeight} mm. Lower Module width and Bar height, or choose a larger label.':'“{name}”尺寸 {width} × {height} mm，但 {labelWidth} × {labelHeight} mm 的标签只放得下 {roomWidth} × {roomHeight} mm。请调小模块宽度和条高，或换更大的标签。',
'“{name}” is {width} × {height} mm, but a {labelWidth} × {labelHeight} mm label has room for {roomWidth} × {roomHeight} mm. Lower Module width, or choose a larger label.':'“{name}”尺寸 {width} × {height} mm，但 {labelWidth} × {labelHeight} mm 的标签只放得下 {roomWidth} × {roomHeight} mm。请调小模块宽度，或换更大的标签。',

'Technical details: {detail}':'技术详情：{detail}',
// The batch import's check of every row (src/core/sheet.ts).
'Checking rows… {done} of {total}':'正在检查每一行… {done} / {total}',
'{bad} of {total} rows have problems. Nothing has been imported yet.':'共 {total} 行，其中 {bad} 行有问题。还没有导入任何数据。',
'Row {number}':'第 {number} 行',
'Import only the {count} rows without problems':'只导入没有问题的 {count} 行',
'Saved and opened {name}.':'已保存并打开 {name}。',
'Saved {name}.':'已保存 {name}。',
'Worksheet “{sheet}”: {count} rows. To change the data, edit the workbook and choose it again.':'工作表“{sheet}”：{count} 行。要修改数据，请在 Excel 里改好后重新选择这个文件。',
'Copies is empty.':'份数是空的。',
'Copies must be a whole number from 1 to 10,000.':'份数必须是 1 到 10,000 之间的整数。',
'Barcode data is empty.':'条码数据是空的。',
'Excel turned this number into scientific notation and dropped digits. In Excel, format the column as Text and enter the numbers again.':'Excel 把这个数字变成了科学计数法，后面的位数已经丢失。请在 Excel 里把这一列设为“文本”格式，再重新输入这些数字。',
'This file is not an Excel workbook (.xlsx). Save it from Excel as .xlsx or CSV.':'这个文件不是 Excel 工作簿（.xlsx）。请在 Excel 里另存为 .xlsx 或 CSV。',
'The workbook has no worksheet.':'这个工作簿里没有工作表。',
'These values all have {digits} digits, which matches {name} rather than {current}.':'这些数据都是 {digits} 位数字，更像 {name} 而不是 {current}。','Switch to {name}':'切换为 {name}',
});

  // Thrown messages and warnings, which reach people through the error line.
  const owned=['src/renderer/main.tsx','src/core/barcode.ts','src/core/batch.ts','src/core/sheet.ts','src/core/model.ts','src/core/assistants.ts','src/renderer/export.ts','electron/main.ts'];
  for(const f of owned){const text=fs.readFileSync(at(f),'utf8'),sf=ts.createSourceFile(f,text,ts.ScriptTarget.Latest,true,f.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);function walk(n){if(ts.isCallExpression(n)&&n.expression.getText(sf)==='Error'&&n.arguments.length&&ts.isStringLiteral(n.arguments[0]))pairs[n.arguments[0].text]??='';if(ts.isCallExpression(n)&&n.expression.getText(sf)==='warnings.push')for(const a of n.arguments)if(ts.isStringLiteral(a))pairs[a.text]??='';ts.forEachChild(n,walk);}walk(sf)}

  // Catalog prose: every format's one-line usage, hint and category.
  for (const type of JSON.parse(read('src/core/catalog.json')))
    for (const key of ['usage', 'hint', 'category']) if (type[key]) pairs[type[key]] ??= '';
  return pairs;
}
