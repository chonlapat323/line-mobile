import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import { useAuthStore } from "./useAuthStore";
import { APP_VERSION, UploadErrorKind, flushUploadReports, getNetworkInfo, queueUploadReport } from "./upload-report";

// Production URL: https://sales.beautyup-enterprise.com
// Local dev: ใช้ EXPO_PUBLIC_API_URL ใน .env (ต้องเป็น IP เครื่อง ไม่ใช่ localhost)
// ตัวอย่าง .env → EXPO_PUBLIC_API_URL=http://192.168.1.10:3002
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://sales.beautyup-enterprise.com";

const TIMEOUT_MS = 10000; // 10 วินาที

function getToken() {
  return useAuthStore.getState().token;
}

async function request(path: string, options: RequestInit = {}) {
  const token = await getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (res.status === 401) {
      if (path !== "/auth/login") {
        useAuthStore.getState().signOut();
        router.replace("/login");
      }
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.message || "อีเมลหรือรหัสผ่านไม่ถูกต้อง");
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message || "Request failed");
    }
    return res.json();
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("การเชื่อมต่อหมดเวลา กรุณาตรวจสอบ internet");
    }
    if (err instanceof TypeError && err.message.includes("Network request failed")) {
      throw new Error("ไม่สามารถเชื่อมต่อ server ได้ กรุณาตรวจสอบ internet");
    }
    throw err;
  }
}

/** error จากการส่ง multipart พร้อมรายละเอียดสำหรับวิเคราะห์ปัญหา */
export class UploadError extends Error {
  constructor(
    message: string,
    public kind: UploadErrorKind,
    public info: { status?: number; progressPct: number; bytesSent: number; bytesTotal: number; durationMs: number },
  ) {
    super(message);
    this.name = "UploadError";
  }
}

function uploadErrorMessage(kind: UploadErrorKind, progressPct: number, status?: number, serverMsg?: string) {
  if (kind === "network") {
    return progressPct > 0
      ? `เน็ตหลุดระหว่างส่งข้อมูล (ส่งได้ ${progressPct}%) กรุณาตรวจสอบสัญญาณแล้วลองใหม่`
      : "ไม่สามารถเชื่อมต่อ server ได้ กรุณาตรวจสอบ internet";
  }
  if (kind === "timeout") {
    return `การเชื่อมต่อหมดเวลา (ส่งได้ ${progressPct}%) สัญญาณอาจช้า กรุณาลองใหม่`;
  }
  if (kind === "http") return serverMsg || `เกิดข้อผิดพลาดที่ server (รหัส ${status})`;
  return "ข้อมูลตอบกลับจาก server ไม่ถูกต้อง";
}

function xhrMultipart(
  path: string,
  formData: FormData,
  timeoutMs = 30000,
  extraHeaders: Record<string, string> = {},
): Promise<any> {
  const token = getToken();
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let bytesSent = 0;
    let bytesTotal = 0;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${path}`);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    for (const [k, v] of Object.entries(extraHeaders)) xhr.setRequestHeader(k, v);
    xhr.timeout = timeoutMs;
    if (xhr.upload) {
      xhr.upload.onprogress = (e) => {
        bytesSent = e.loaded;
        if (e.total) bytesTotal = e.total;
      };
    }
    const fail = (kind: UploadErrorKind, status?: number, serverMsg?: string) => {
      const progressPct = bytesTotal > 0 ? Math.round((bytesSent / bytesTotal) * 100) : 0;
      reject(new UploadError(uploadErrorMessage(kind, progressPct, status, serverMsg), kind, {
        status, progressPct, bytesSent, bytesTotal, durationMs: Date.now() - startedAt,
      }));
    };
    xhr.onload = () => {
      if (xhr.status === 401) {
        useAuthStore.getState().signOut();
        router.replace("/login");
        reject(new Error("Session หมดอายุ กรุณา login ใหม่"));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        let serverMsg: string | undefined;
        try { serverMsg = JSON.parse(xhr.responseText).message; } catch { /* not JSON */ }
        fail("http", xhr.status, serverMsg);
        return;
      }
      try { resolve(JSON.parse(xhr.responseText)); }
      catch { fail("bad_response", xhr.status); }
    };
    xhr.onerror = () => fail("network");
    xhr.ontimeout = () => fail("timeout");
    xhr.send(formData);
  });
}

function genClientRequestId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

const VISIT_TIMEOUT_MS = 180000; // 180 วินาที
const VISIT_RETRY_DELAYS_MS = [2000, 5000]; // ส่งซ้ำอัตโนมัติสูงสุด 2 ครั้ง

/**
 * บันทึกทริป: ใช้ clientRequestId เดียวกันทุกครั้งที่ส่งซ้ำ เพื่อให้ server ไม่บันทึกทริปซ้ำ
 * ส่งซ้ำอัตโนมัติเฉพาะเมื่อเน็ตหลุด (หมดเวลาไม่ส่งซ้ำ) และเก็บรายงานทุกครั้งที่ล้มไว้ส่งขึ้น server
 */
async function createVisitWithRetry(formData: FormData, meta: { imageCount: number }) {
  const clientRequestId = genClientRequestId();
  formData.append("clientRequestId", clientRequestId);
  const maxAttempts = VISIT_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; ; attempt++) {
    const network = await getNetworkInfo();
    try {
      const res = await xhrMultipart("/visits", formData, VISIT_TIMEOUT_MS, {
        "X-Client-Request-Id": clientRequestId,
        "X-Attempt": String(attempt),
        "X-App-Version": APP_VERSION,
      });
      if (attempt > 1) {
        queueUploadReport({ event: "visit_upload_recovered", clientRequestId, attempt, network });
      }
      flushUploadReports(API_URL, getToken());
      return res;
    } catch (err) {
      const isUploadErr = err instanceof UploadError;
      queueUploadReport({
        event: "visit_upload_failed",
        clientRequestId,
        attempt,
        maxAttempts,
        kind: isUploadErr ? err.kind : "other",
        message: err instanceof Error ? err.message : String(err),
        ...(isUploadErr ? err.info : {}),
        imageCount: meta.imageCount,
        network,
      });
      const retryable = isUploadErr && err.kind === "network"; // หมดเวลา (180 วิ) ไม่ส่งซ้ำ
      if (!retryable || attempt >= maxAttempts) {
        flushUploadReports(API_URL, getToken());
        if (isUploadErr && retryable && attempt > 1) {
          throw new UploadError(`${err.message} (ลองส่งแล้ว ${attempt} ครั้ง)`, err.kind, err.info);
        }
        throw err;
      }
      await new Promise((r) => setTimeout(r, VISIT_RETRY_DELAYS_MS[attempt - 1]));
    }
  }
}

export const api = {
  login: (email: string, password: string) =>
    request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),

  getUsers: () => request("/users"),
  getMe: () => request("/users/me"),
  getVerificationCode: (userId: string) => request(`/users/${userId}/verification-code`),
  getHistory: () => request("/line/history"),
  getSettings: () => request("/settings"),

  sendMessage: (formData: FormData): Promise<any> =>
    xhrMultipart("/line/send", formData),

  createVisit: (formData: FormData, meta: { imageCount: number } = { imageCount: 0 }): Promise<any> =>
    createVisitWithRetry(formData, meta),

  verifySlip: (fileUri: string, fileName: string): Promise<any> => {
    const fd = new FormData();
    fd.append("slip", { uri: fileUri, name: fileName, type: "image/jpeg" } as any);
    return xhrMultipart("/visits/verify-slip", fd, 30000);
  },

  getVisits: (params?: {
    dateFrom?: string; dateTo?: string; filterUserId?: string;
    province?: string; district?: string;
    tripType?: string; customerType?: string; visitType?: string;
    search?: string;
  }) => {
    const q = new URLSearchParams({ limit: "200" });
    if (params?.dateFrom) q.set("dateFrom", params.dateFrom);
    if (params?.dateTo) q.set("dateTo", params.dateTo);
    if (params?.filterUserId) q.set("filterUserId", params.filterUserId);
    if (params?.province) q.set("province", params.province);
    if (params?.district) q.set("district", params.district);
    if (params?.tripType) q.set("tripType", params.tripType);
    if (params?.customerType) q.set("customerType", params.customerType);
    if (params?.visitType) q.set("visitType", params.visitType);
    if (params?.search) q.set("search", params.search);
    return request(`/visits?${q.toString()}`);
  },
  deleteVisit: (id: string) => request(`/visits/${id}`, { method: "DELETE" }),
  updateVisit: (id: string, data: { shopName?: string; result?: string; orderAmount?: number | null; details?: string }) =>
    request(`/visits/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  updateMe: (data: { bankName?: string; bankAccount?: string }) =>
    request("/users/me", { method: "PATCH", body: JSON.stringify(data) }),
  getMyCommission: (month: string) => request(`/visits/my-commission?month=${month}`),

  submitSlip: (data: object) =>
    request("/slips", { method: "POST", body: JSON.stringify(data) }),
  getSlips: (params?: { dateFrom?: string; dateTo?: string; status?: string }) => {
    const q = new URLSearchParams();
    if (params?.dateFrom) q.set("dateFrom", params.dateFrom);
    if (params?.dateTo) q.set("dateTo", params.dateTo);
    if (params?.status) q.set("status", params.status);
    const qs = q.toString();
    return request(qs ? `/slips?${qs}` : "/slips");
  },
  getMyOutstandingDebt: () => request("/commission-adjustments/me/outstanding"),
  changePassword: (currentPassword: string, newPassword: string) =>
    request("/users/me/password", { method: "PATCH", body: JSON.stringify({ currentPassword, newPassword }) }),
  forceChangePassword: (newPassword: string) =>
    request("/users/me/force-change-password", { method: "PATCH", body: JSON.stringify({ newPassword }) }),
  getLastVisitByShop: (shopName: string) =>
    request(`/visits/last-by-shop?shopName=${encodeURIComponent(shopName)}`),
  searchShopContacts: (query: string) =>
    request(`/shop-contacts/search?q=${encodeURIComponent(query)}`),
  shopContactExists: (name: string): Promise<{ exists: boolean }> =>
    request(`/shop-contacts/exists?name=${encodeURIComponent(name)}`),
};

export async function saveToken(token: string, user: object) {
  await SecureStore.setItemAsync("token", token);
  await SecureStore.setItemAsync("user", JSON.stringify(user));
}

export async function clearToken() {
  await SecureStore.deleteItemAsync("token");
  await SecureStore.deleteItemAsync("user");
}

export async function saveCredentials(email: string, password: string) {
  await SecureStore.setItemAsync("cred_email", email);
  await SecureStore.setItemAsync("cred_password", password);
}

export async function getStoredCredentials() {
  const email = await SecureStore.getItemAsync("cred_email");
  const password = await SecureStore.getItemAsync("cred_password");
  if (email && password) return { email, password };
  return null;
}

export async function clearCredentials() {
  await SecureStore.deleteItemAsync("cred_email");
  await SecureStore.deleteItemAsync("cred_password");
}

export async function getStoredUser() {
  const u = await SecureStore.getItemAsync("user");
  return u ? JSON.parse(u) : null;
}
