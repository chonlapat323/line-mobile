jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, UploadError } from './api';

global.fetch = jest.fn().mockResolvedValue({ ok: true }) as any;

// XMLHttpRequest ปลอม: แต่ละครั้งที่ส่งจะทำตาม "บท" ที่กำหนดไว้ใน script
type Step = 'ok' | 'network' | 'network50' | 'timeout' | 'http500';
let script: Step[] = [];
const sent: { headers: Record<string, string>; body: any }[] = [];

class FakeXHR {
  headers: Record<string, string> = {};
  status = 0; responseText = ''; timeout = 0;
  upload: any = {};
  onload: any; onerror: any; ontimeout: any;
  open() {}
  setRequestHeader(k: string, v: string) { this.headers[k] = v; }
  send(body: any) {
    sent.push({ headers: this.headers, body });
    const step = script.shift() ?? 'ok';
    setTimeout(() => {
      if (step === 'network50') this.upload.onprogress?.({ loaded: 50, total: 100 });
      if (step === 'ok') { this.status = 200; this.responseText = '{"record":{"id":"v1"}}'; this.onload(); }
      else if (step === 'http500') { this.status = 500; this.responseText = '{"message":"boom"}'; this.onload(); }
      else if (step === 'timeout') this.ontimeout();
      else this.onerror();
    }, 0);
  }
}
(global as any).XMLHttpRequest = FakeXHR;

function makeFd() {
  const appended: [string, string][] = [];
  return { append: (k: string, v: string) => appended.push([k, v]), appended } as any;
}

async function run(steps: Step[]) {
  script = steps;
  const fd = makeFd();
  const p = api.createVisit(fd, { imageCount: 3 });
  p.catch(() => {});
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(6000);
  return { p, fd };
}

async function pendingReports(): Promise<any[]> {
  return JSON.parse((await AsyncStorage.getItem('pending_upload_reports')) || '[]');
}

beforeEach(async () => {
  jest.useFakeTimers();
  sent.length = 0;
  await AsyncStorage.clear();
  (global.fetch as jest.Mock).mockResolvedValue({ ok: false }); // ไม่ให้ flush ล้างรายงานระหว่างเทสต์
});
afterEach(() => jest.useRealTimers());

describe('createVisit — ส่งซ้ำและรายงาน', () => {
  it('สำเร็จครั้งแรก → ส่งครั้งเดียว พร้อม clientRequestId และ header', async () => {
    const { p, fd } = await run(['ok']);
    await expect(p).resolves.toEqual({ record: { id: 'v1' } });
    expect(sent).toHaveLength(1);
    const id = fd.appended.find(([k]: [string]) => k === 'clientRequestId')?.[1];
    expect(id).toBeTruthy();
    expect(sent[0].headers['X-Client-Request-Id']).toBe(id);
    expect(sent[0].headers['X-Attempt']).toBe('1');
  });

  it('เน็ตหลุด 1 ครั้งแล้วสำเร็จ → ส่งซ้ำด้วยรหัสเดิม', async () => {
    const { p } = await run(['network', 'ok']);
    await expect(p).resolves.toBeTruthy();
    expect(sent).toHaveLength(2);
    expect(sent[1].headers['X-Client-Request-Id']).toBe(sent[0].headers['X-Client-Request-Id']);
    expect(sent[1].headers['X-Attempt']).toBe('2');
    const reports = await pendingReports();
    expect(reports.map((r) => r.event)).toEqual(['visit_upload_failed', 'visit_upload_recovered']);
  });

  it('เน็ตหลุดทั้ง 3 ครั้ง → ล้ม บอก % และจำนวนครั้ง มีรายงาน 3 รายการ', async () => {
    const { p } = await run(['network50', 'network50', 'network50']);
    await expect(p).rejects.toThrow('เน็ตหลุดระหว่างส่งข้อมูล (ส่งได้ 50%) กรุณาตรวจสอบสัญญาณแล้วลองใหม่ (ลองส่งแล้ว 3 ครั้ง)');
    expect(sent).toHaveLength(3);
    const reports = await pendingReports();
    expect(reports).toHaveLength(3);
    expect(reports[0]).toMatchObject({ kind: 'network', progressPct: 50, imageCount: 3, attempt: 1 });
    expect(reports[0].network).toMatchObject({ type: 'wifi' });
    expect(reports[0].device).toMatchObject({ appVersion: expect.any(String) });
  });

  it('หมดเวลา → ไม่ส่งซ้ำ แจ้ง error ทันที', async () => {
    const { p } = await run(['timeout', 'ok']);
    await expect(p).rejects.toThrow('การเชื่อมต่อหมดเวลา');
    expect(sent).toHaveLength(1);
  });

  it('server ตอบ error (500) → ไม่ส่งซ้ำ แสดงข้อความจาก server', async () => {
    const { p } = await run(['http500']);
    await expect(p).rejects.toThrow('boom');
    expect(sent).toHaveLength(1);
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.kind).toBe('http');
  });
});
