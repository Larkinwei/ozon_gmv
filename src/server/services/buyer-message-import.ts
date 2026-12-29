import ExcelJS from "exceljs";
import JSZip from "jszip";

// 名单导出器使用 x: 前缀，ExcelJS 仅按无前缀的节点名读取。
async function workbookBytes(file: Buffer) {
  const archive = await JSZip.loadAsync(file);
  const workbook = await archive.file("xl/workbook.xml")?.async("string");
  if (!workbook?.includes("<x:workbook")) return file;
  for (const entry of archive.file(/^xl\/.*\.xml$/)) {
    const xml = await entry.async("string");
    archive.file(entry.name, xml.replace(/<(\/?)x:/g, "<$1"));
  }
  return archive.generateAsync({ type: "nodebuffer" });
}

export interface Recipient {
  row: number;
  posting: string;
  buyer: string;
}

export async function readRecipients(file: Buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(await workbookBytes(file) as unknown as ExcelJS.Buffer, { ignoreNodes: ["tableParts"] });
  } catch {
    throw new Error("无法读取工作簿，请上传未加密的 .xlsx 文件");
  }
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount > 50001) throw new Error("第一张工作表应包含表头和最多 5 万行数据");
  let orderColumn = 0;
  let buyerColumn = 0;
  sheet.getRow(1).eachCell((cell, column) => {
    const title = cell.text.replace(/\s/g, "");
    if (/^(完整订单号（三段）|订单号|货件编号)$/.test(title)) {
      if (orderColumn) throw new Error("检测到多个订单号列，请只保留完整的三段订单号列");
      orderColumn = column;
    }
    if (title === "买家ID") buyerColumn = column;
  });
  if (!orderColumn) throw new Error("第一张工作表缺少「完整订单号（三段）」、「订单号」或「货件编号」列");
  const recipients = new Map<string, Recipient>();
  let duplicates = 0;
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    const posting = row.getCell(orderColumn).text.trim().replace(/[‐‑–]/gu, "-");
    const explicit = buyerColumn ? row.getCell(buyerColumn).text.trim() : "";
    if (!posting && !explicit && !row.actualCellCount) return;
    if (!/^\d{1,30}-\d{1,20}-\d{1,10}$/.test(posting)) throw new Error(`第 ${number} 行缺少有效的三段订单号`);
    const buyer = posting.split("-")[0]!.replace(/^0+/, "");
    if (!buyer || (explicit && explicit.replace(/^0+/, "") !== buyer)) {
      throw new Error(`第 ${number} 行买家 ID 与订单号不符`);
    }
    if (recipients.has(buyer)) duplicates++;
    else recipients.set(buyer, { row: number, posting, buyer });
  });
  if (!recipients.size) throw new Error("没有可用订单");
  return { recipients: [...recipients.values()], duplicates };
}
