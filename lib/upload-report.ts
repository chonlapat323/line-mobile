import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { Platform } from "react-native";
import appJson from "../app.json";

// เก็บรายงานตอนส่งทริปไม่สำเร็จไว้ในเครื่องก่อน แล้วส่งขึ้น API (/client-logs) เมื่อเน็ตกลับมา
// เพื่อให้รู้สาเหตุจริง (เน็ตหลุดตอนกี่ %, WiFi/4G, รุ่นเครื่อง ฯลฯ) แทนการเดา

const KEY = "pending_upload_reports";
const MAX_PENDING = 30;

export const APP_VERSION: string = appJson.expo.version;

export type UploadErrorKind = "network" | "timeout" | "http" | "bad_response";

export async function getNetworkInfo() {
  try {
    const s = await NetInfo.fetch();
    return {
      type: s.type,
      isConnected: s.isConnected,
      isInternetReachable: s.isInternetReachable,
      cellularGeneration: s.type === "cellular" ? (s.details as any)?.cellularGeneration ?? null : null,
    };
  } catch {
    return { type: "unknown" };
  }
}

export function deviceInfo() {
  const c: any = Platform.constants ?? {};
  return {
    os: Platform.OS,
    osVersion: String(Platform.Version),
    model: c.Model ?? c.model ?? null,
    brand: c.Brand ?? null,
    appVersion: APP_VERSION,
  };
}

export async function queueUploadReport(report: Record<string, unknown>) {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list: unknown[] = raw ? JSON.parse(raw) : [];
    list.push({ ...report, device: deviceInfo(), reportedAt: new Date().toISOString() });
    await AsyncStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_PENDING)));
  } catch {
    // การเก็บรายงานต้องไม่ทำให้แอปพัง
  }
}

let flushing = false;

/** ส่งรายงานที่ค้างในเครื่องขึ้น API ถ้าส่งไม่ได้จะเก็บไว้ส่งครั้งหน้า (ไม่ logout ผู้ใช้แม้ได้ 401) */
export async function flushUploadReports(apiUrl: string, token: string | null) {
  if (flushing || !token) return;
  flushing = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list: unknown[] = raw ? JSON.parse(raw) : [];
    if (list.length === 0) return;
    const res = await fetch(`${apiUrl}/client-logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reports: list }),
    });
    if (res.ok) {
      // ลบเฉพาะรายการที่ส่งไปแล้ว เผื่อมีรายงานใหม่เข้ามาระหว่างส่ง
      const nowRaw = await AsyncStorage.getItem(KEY);
      const nowList: unknown[] = nowRaw ? JSON.parse(nowRaw) : [];
      await AsyncStorage.setItem(KEY, JSON.stringify(nowList.slice(list.length)));
    }
  } catch {
    // ส่งไม่ได้ → เก็บไว้ส่งครั้งหน้า
  } finally {
    flushing = false;
  }
}
