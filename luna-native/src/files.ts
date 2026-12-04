// 文件选择与读取（原生端导入用）：expo-document-picker 选文件后以文本读回，
// 与原型 <input type=file> + FileReader 语义一致（选文件后自动导入）。

import * as DocumentPicker from "expo-document-picker";
import { readAsStringAsync } from "expo-file-system/legacy";

// 选一个文本类文件并读回内容；用户取消返回 null，读取失败抛错
export async function pickTextFile(types: string[] = ["application/json", "text/plain", "*/*"]): Promise<string | null> {
  const res = await DocumentPicker.getDocumentAsync({ type: types, copyToCacheDirectory: true });
  if (res.canceled || !res.assets || res.assets.length === 0) return null;
  return readAsStringAsync(res.assets[0].uri);
}
