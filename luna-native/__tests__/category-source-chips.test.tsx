// QA 基线（2026-12-12，Lu 确认；2026-12-21 局部修订）：分类签 = 「全部」+
// 当前源站分类表原样，去掉固定电影/电视剧/动漫/综艺/纪录片父签；
// 不做别名/关键词展开。本文件天涯式分类表无 type_pid，故点签只按自身
// type_id 查询；有子签的父签聚合子签（2026-12-21 Lu 选定）见
// exception 10.1 / logic C2 / five-problems-app P4。源站没有的分类不补，源站顺序不重排，
// 重名分类（不同 type_id）各自成签可区分；分类表为空只剩「全部」。
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string) => ({
  vod_id: id,
  vod_name: name,
  vod_pic: "",
  type_name: "电影",
  vod_year: 2024,
  vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8",
});

// 天涯式分类表：无 type_pid，且缺电视剧/动漫/综艺/纪录片，含重名国产剧（13/23）
const classes = [
  { type_id: 1, type_name: "电影" },
  { type_id: 6, type_name: "动作片" },
  { type_id: 13, type_name: "国产剧" },
  { type_id: 23, type_name: "国产剧" },
  { type_id: 54, type_name: "短剧" },
  { type_id: 55, type_name: "伦理" },
];

let requested: string[] = [];
const mockFetch = makeFetchMock(async (u) => {
  requested.push(u);
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.includes("ac=videolist") && u.includes("t=6")) return jsonRes({ list: [vod(601, "动作甲")], pagecount: 1 });
  if (u.includes("ac=videolist") && u.includes("t=23")) return jsonRes({ list: [vod(2301, "海外国产甲")], pagecount: 1 });
  if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: [vod(101, "电影甲")], pagecount: 1 });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [vod(901, "全部甲")], class: classes, pagecount: 1 });
  }
  return jsonRes({}, 404);
});

beforeEach(async () => {
  requested = [];
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  installFetch(mockFetch);
});

describe("分类签按源站原样（2026-12-12）", () => {
  it("全部保留 + 源站分类原样顺序，源站没有的固定父签不补", async () => {
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("全部甲"));
    await waitFor(() => u.getByLabelText("短剧"));
    for (const name of ["全部", "电影", "动作片", "短剧"]) u.getByLabelText(name);
    expect(u.getAllByLabelText("国产剧")).toHaveLength(2);
    for (const absent of ["电视剧", "动漫", "综艺", "纪录片", "伦理"]) {
      expect(u.queryByLabelText(absent)).toBeNull();
    }
  });

  it("点动作片只按 t=6 查询，不展开父类", async () => {
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("动作片"));
    requested = [];
    await fireEvent.press(u.getByLabelText("动作片"));
    await waitFor(() => u.getByText("动作甲"));
    const catReqs = requested.filter((x) => x.includes("ac=videolist") && x.includes("t="));
    expect(catReqs).toHaveLength(1);
    expect(catReqs[0]).toContain("t=6");
  });

  it("重名分类第二个签按自身 t=23 查询", async () => {
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => expect(u.getAllByLabelText("国产剧")).toHaveLength(2));
    requested = [];
    await fireEvent.press(u.getAllByLabelText("国产剧")[1]);
    await waitFor(() => u.getByText("海外国产甲"));
    const catReqs = requested.filter((x) => x.includes("ac=videolist") && x.includes("t="));
    expect(catReqs).toHaveLength(1);
    expect(catReqs[0]).toContain("t=23");
  });
});
