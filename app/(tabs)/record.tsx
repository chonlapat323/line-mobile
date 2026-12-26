import { useState, useEffect, useCallback } from "react";
import {
  View, Text, TextInput, TouchableOpacity, Modal, FlatList,
  ScrollView, ActivityIndicator, Image, StyleSheet,
  KeyboardAvoidingView, Platform, RefreshControl, Linking, Keyboard, Alert,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { api, getStoredUser } from "@/lib/api";
import { AppAlert, AlertButton } from "@/lib/AppModal";
import { PROVINCES, BANGKOK_DISTRICTS, BANGKOK_PROVINCE, PROVINCE_AMPHOES } from "@/lib/thai-places";
import { getShopHistory, saveShopToHistory } from "@/lib/shop-history";
import { colors, radius, shadows } from "@/lib/theme";

const MIN_IMAGES = 3;

interface PickedImage { uri: string; name: string; type: string; }

type TripType = "plan" | "off_plan";
type CustomerType = "new" | "existing";
type VisitType = "tak" | "dem" | "tel";
type ResultType = "buy" | "no_buy" | "not_found";

const IMAGE_SLOTS = [
  { key: "xray",    label: "ลีคชีต" },
  { key: "front1",  label: "หน้าร้าน 1" },
  { key: "front2",  label: "หน้าร้าน 2" },
  { key: "inside1", label: "ภายในร้าน 1" },
  { key: "inside2", label: "ภายในร้าน 2" },
  { key: "line",    label: "หน้าจอ LINE" },
] as const;

type SlotKey = typeof IMAGE_SLOTS[number]["key"];
type SlotImages = Record<SlotKey, PickedImage | null>;
const EMPTY_SLOTS: SlotImages = { xray: null, front1: null, front2: null, inside1: null, inside2: null, line: null };

const RESULT_OPTIONS: { key: ResultType; emoji: string; label: string }[] = [
  { key: "buy",       emoji: "🛍️", label: "ออเดอร์" },
  { key: "no_buy",    emoji: "🙅", label: "ไม่ออเดอร์" },
  { key: "not_found", emoji: "🔍", label: "ไม่พบ" },
];

export default function RecordScreen() {
  const [userId, setUserId] = useState<string | null>(null);
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [shopName, setShopName] = useState("ร้านบิ๊กบิวตี้");
  const [shopHistory, setShopHistory] = useState<string[]>([]);
  const [flowShopSuggestions, setFlowShopSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [province, setProvince] = useState("กรุงเทพมหานคร");
  const [district, setDistrict] = useState("ลาดพร้าว");
  const [shopNote, setShopNote] = useState("");
  const [shopPhone, setShopPhone] = useState("");
  const [showProvincePicker, setShowProvincePicker] = useState(false);
  const [showDistrictPicker, setShowDistrictPicker] = useState(false);
  const [showAmphoePicker, setShowAmphoePicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [tripType, setTripType] = useState<TripType | null>("plan");
  const [customerType, setCustomerType] = useState<CustomerType | null>("existing");
  const [visitType, setVisitType] = useState<VisitType | null>("dem");
  const [result, setResult] = useState<ResultType | null>("buy");
  const [details, setDetails] = useState("ลูกค้าสนใจสินค้าใหม่ พร้อมสั่งซื้อครับ");
  const [orderAmount, setOrderAmount] = useState("");
  const [slotImages, setSlotImages] = useState<SlotImages>({ ...EMPTY_SLOTS });
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [quotationImage, setQuotationImage] = useState<PickedImage | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);
  const [savedShop, setSavedShop] = useState("");
  const [appAlert, setAppAlert] = useState<{ visible: boolean; type: "error" | "confirm" | "info"; title: string; message: string; buttons: AlertButton[] }>({ visible: false, type: "error", title: "", message: "", buttons: [] });

  function showAlert(type: "error" | "confirm" | "info", title: string, message = "", buttons?: AlertButton[]) {
    setAppAlert({ visible: true, type, title, message, buttons: buttons ?? [{ text: "ตกลง", onPress: () => setAppAlert((p) => ({ ...p, visible: false })) }] });
  }

  useEffect(() => {
    getStoredUser().then((u) => { if (u) setUserId(u.id); });
    getShopHistory().then(setShopHistory);
    captureLocation();
  }, []);

  // Server-side shop-name autocomplete (FlowAccount contacts), debounced.
  useEffect(() => {
    const q = shopName.trim();
    if (q.length < 2) { setFlowShopSuggestions([]); return; }
    const timer = setTimeout(() => {
      api.searchShopContacts(q)
        .then((rows: { contactName: string }[]) => setFlowShopSuggestions(rows.map((r) => r.contactName)))
        .catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [shopName]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([captureLocation(), getShopHistory().then(setShopHistory)]);
    setRefreshing(false);
  }, []);

  async function captureLocation() {
    setLocationLoading(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        showAlert("confirm", "ไม่ได้รับอนุญาต", "กรุณาเปิดสิทธิ์ Location เพื่อบันทึกพิกัด", [
          { text: "ไม่ใช่ตอนนี้", style: "cancel", onPress: () => setAppAlert((p) => ({ ...p, visible: false })) },
          { text: "ไปที่ตั้งค่า", onPress: () => { setAppAlert((p) => ({ ...p, visible: false })); Linking.openSettings(); } },
        ]);
        return;
      }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setLatitude(loc.coords.latitude);
      setLongitude(loc.coords.longitude);
    } catch {
      showAlert("error", "ข้อผิดพลาด", "ไม่สามารถดึงพิกัดได้ กรุณาตรวจสอบ GPS");
    } finally {
      setLocationLoading(false);
    }
  }

  async function prefillFromLastVisit(name: string) {
    try {
      const last = await api.getLastVisitByShop(name);
      if (!last) return;
      if (last.province) setProvince(last.province);
      if (last.district !== undefined) setDistrict(last.district ?? "");
      if (last.shopNote !== undefined) setShopNote(last.shopNote ?? "");
      if (last.shopPhone !== undefined) setShopPhone(last.shopPhone ?? "");
    } catch { /* silent — pre-fill is best-effort */ }
  }

  async function parseAsset(uri: string): Promise<PickedImage> {
    const converted = await ImageManipulator.manipulateAsync(
      uri,
      [{ resize: { width: 1600 } }],
      { compress: 0.65, format: ImageManipulator.SaveFormat.JPEG }
    );
    const name = (converted.uri.split("/").pop() || "image").replace(/\.[^.]+$/, "") + ".jpg";
    return { uri: converted.uri, name, type: "image/jpeg" };
  }

  function pickForSlot(slotKey: SlotKey) {
    Alert.alert("เพิ่มรูป", "", [
      {
        text: "ถ่ายรูป", onPress: async () => {
          const { granted } = await ImagePicker.requestCameraPermissionsAsync();
          if (!granted) { showAlert("error", "ไม่ได้รับอนุญาต", "กรุณาเปิดสิทธิ์กล้องในการตั้งค่า"); return; }
          const res = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"] as any, quality: 0.8, allowsEditing: false });
          if (!res.canceled && res.assets[0]) { const img = await parseAsset(res.assets[0].uri); setSlotImages((prev) => ({ ...prev, [slotKey]: img })); }
        },
      },
      {
        text: "เลือกจาก Gallery", onPress: async () => {
          const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"] as any, allowsMultipleSelection: false, quality: 0.8, allowsEditing: false });
          if (!res.canceled && res.assets[0]) { const img = await parseAsset(res.assets[0].uri); setSlotImages((prev) => ({ ...prev, [slotKey]: img })); }
        },
      },
      { text: "ยกเลิก", style: "cancel" },
    ]);
  }

  function pickQuotation() {
    Alert.alert("แนบหลักฐาน", "", [
      {
        text: "ถ่ายรูป", onPress: async () => {
          const { granted } = await ImagePicker.requestCameraPermissionsAsync();
          if (!granted) { showAlert("error", "ไม่ได้รับอนุญาต", "กรุณาเปิดสิทธิ์กล้องในการตั้งค่า"); return; }
          const res = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"] as any, quality: 0.8, allowsEditing: false });
          if (!res.canceled && res.assets[0]) setQuotationImage(await parseAsset(res.assets[0].uri));
        },
      },
      {
        text: "เลือกจาก Gallery", onPress: async () => {
          const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"] as any, allowsMultipleSelection: false, quality: 0.8 });
          if (!res.canceled && res.assets[0]) setQuotationImage(await parseAsset(res.assets[0].uri));
        },
      },
      { text: "ยกเลิก", style: "cancel" },
    ]);
  }

  async function handleSubmit() {
    const name = shopName.trim();
    let shopExists = true;
    try {
      shopExists = (await api.shopContactExists(name)).exists;
    } catch {
      // Can't reach the check — don't block the trip submission over it, just skip the popup.
    }

    if (shopExists) {
      submitVisit(false);
      return;
    }

    showAlert(
      "confirm",
      "ร้านนี้ยังไม่มีในระบบ",
      `"${name}" ยังไม่มีในระบบร้านค้า ต้องการเพิ่มเป็นร้านใหม่ไหมครับ? (ถ้าไม่เพิ่ม ก็ยังบันทึกทริปนี้ได้ตามปกติ แค่จะไม่เพิ่มร้านนี้เข้าระบบ)`,
      [
        { text: "แก้ไขชื่อร้าน", style: "cancel", onPress: () => setAppAlert((p) => ({ ...p, visible: false })) },
        { text: "ส่งโดยไม่เพิ่ม", onPress: () => { setAppAlert((p) => ({ ...p, visible: false })); submitVisit(false); } },
        { text: "เพิ่มร้านใหม่", onPress: () => { setAppAlert((p) => ({ ...p, visible: false })); submitVisit(true); } },
      ],
    );
  }

  async function submitVisit(confirmNewShop: boolean) {
    setLoading(true);
    try {
      const fd = new FormData();
      IMAGE_SLOTS.forEach((slot) => {
        const img = slotImages[slot.key];
        if (img) fd.append("images", { uri: img.uri, name: `${slot.key}-${img.name}`, type: img.type } as unknown as Blob);
      });
      fd.append("shopName", shopName.trim());
      fd.append("province", province);
      fd.append("district", district);
      fd.append("shopNote", shopNote);
      fd.append("shopPhone", shopPhone);
      fd.append("latitude", String(latitude ?? 0));
      fd.append("longitude", String(longitude ?? 0));
      fd.append("tripType", tripType!);
      fd.append("customerType", customerType!);
      fd.append("visitType", visitType!);
      fd.append("result", result!);
      fd.append("details", details);
      if (orderAmount.trim()) fd.append("orderAmount", orderAmount.trim());
      if (confirmNewShop) fd.append("confirmNewShop", "true");
      if (quotationImage) fd.append("images", { uri: quotationImage.uri, name: `quotation-${quotationImage.name}`, type: quotationImage.type } as unknown as Blob);
      const imageCount = IMAGE_SLOTS.filter((slot) => slotImages[slot.key]).length + (quotationImage ? 1 : 0);
      await api.createVisit(fd, { imageCount });

      // Local bookkeeping (shop suggestion history) — never let a failure here
      // mask the fact that the visit itself was already saved successfully.
      try {
        await saveShopToHistory(shopName.trim());
        setShopHistory(await getShopHistory());
      } catch (historyErr) {
        console.error("saveShopToHistory failed:", historyErr);
      }

      Keyboard.dismiss();
      setSavedShop(shopName.trim());
      setShowSuccess(true);
      setShopName("");
      setResult(null); setDetails(""); setOrderAmount(""); setShopNote(""); setShopPhone("");
      setSlotImages({ ...EMPTY_SLOTS });
      setQuotationImage(null);
      captureLocation();
    } catch (err: unknown) {
      showAlert("error", "ผิดพลาด", err instanceof Error ? err.message : String(err));
    } finally { setLoading(false); }
  }

  const shopSuggestions = shopName.trim()
    ? Array.from(new Set([
        ...shopHistory.filter((s) => s.toLowerCase().includes(shopName.toLowerCase()) && s !== shopName),
        ...flowShopSuggestions.filter((s) => s !== shopName),
      ])).slice(0, 8)
    : [];

  const isBangkok = province === BANGKOK_PROVINCE;
  const filledCount = IMAGE_SLOTS.filter((s) => slotImages[s.key] !== null).length;
  const slipReady = result !== "buy" || !!orderAmount.trim();

  // Step progress: green when section is complete
  const step1Done = !!shopName.trim() && !!province && !!tripType && !!customerType && !!visitType;
  const step2Done = !!result && slipReady;
  const step3Done = filledCount >= MIN_IMAGES;
  const step4Done = step1Done && step2Done && step3Done;
  const stepsDone = [step1Done, step2Done, step3Done, step4Done];
  const currentStep = !step1Done ? 1 : !step2Done ? 2 : !step3Done ? 3 : 4;

  const canSubmit = step1Done && step2Done && step3Done;

  const filteredProvinces = PROVINCES.filter((p) => p.toLowerCase().includes(pickerSearch.toLowerCase()));
  const filteredDistricts = BANGKOK_DISTRICTS.filter((d) => d.toLowerCase().includes(pickerSearch.toLowerCase()));
  const filteredAmphoes = (PROVINCE_AMPHOES[province] ?? []).filter((a) => a.toLowerCase().includes(pickerSearch.toLowerCase()));

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={{ flex: 1 }}>
        {/* ── Progress Steps (fixed at top) ── */}
        <View style={st.stepsWrap}>
          <View style={st.stepsRow}>
            {["ข้อมูล", "ผลลัพธ์", "รูปภาพ", "ส่ง"].map((label, i) => {
              const num = i + 1;
              const done = stepsDone[i];
              const isCurrent = !done && num === currentStep;
              return [
                <View key={`s${num}`} style={st.stepCol}>
                  <View style={[st.stepCircle, done ? st.stepCircleFilled : isCurrent ? st.stepCircleCurrent : st.stepCircleGrey]}>
                    {done
                      ? <Ionicons name="checkmark" size={12} color="#fff" />
                      : <Text style={[st.stepNum, isCurrent ? st.stepNumCurrent : st.stepNumGrey]}>{num}</Text>
                    }
                  </View>
                  <Text style={[st.stepLabel, done ? st.stepLabelFilled : isCurrent ? st.stepLabelCurrent : st.stepLabelGrey]}>{label}</Text>
                </View>,
                i < 3 && (
                  <View key={`l${num}`} style={[st.stepLine, done ? st.stepLineFilled : st.stepLineGrey]} />
                ),
              ];
            })}
          </View>
        </View>

        <ScrollView
          style={st.container}
          contentContainerStyle={{ paddingBottom: 32 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
        >
        {/* ── GPS Banner ── */}
        <View style={st.gpsBanner}>
          <View style={st.gpsIconCircle}>
            <Ionicons name="location" size={16} color="#fff" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={st.gpsLabel}>GPS พิกัด</Text>
            <Text style={st.gpsCoords}>
              {locationLoading ? "กำลังดึงพิกัด..." : latitude ? `${latitude.toFixed(6)}, ${longitude?.toFixed(6)}` : "ไม่พบพิกัด"}
            </Text>
          </View>
          <TouchableOpacity style={st.gpsRefreshBtn} onPress={captureLocation} disabled={locationLoading}>
            {locationLoading
              ? <ActivityIndicator size="small" color="#fff" />
              : <Ionicons name="refresh" size={14} color="#fff" />}
          </TouchableOpacity>
        </View>

        {/* ── Card 1: ข้อมูลร้าน ── */}
        <View style={st.cardWrap}>
          <View style={st.card}>
            <View style={st.cardHeader}>
              <View style={[st.cardIconBox, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="home-outline" size={16} color={colors.primaryDark} />
              </View>
              <Text style={st.cardTitle}>ข้อมูลร้าน</Text>
            </View>
            <View style={st.cardBody}>
              <Text style={st.fieldLabel}>ชื่อร้าน <Text style={st.req}>*</Text></Text>
              <View style={[st.inputRow, st.inputFocused]}>
                <Ionicons name="search" size={15} color={colors.primary} style={{ marginRight: 8 }} />
                <TextInput
                  style={st.inputText}
                  value={shopName}
                  onChangeText={(t) => { setShopName(t); setShowSuggestions(true); }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                  placeholder="ระบุชื่อร้านค้า"
                  placeholderTextColor={colors.textDisabled}
                />
              </View>
              {showSuggestions && shopSuggestions.length > 0 && (
                <View style={st.suggestionBox}>
                  {shopSuggestions.map((s) => (
                    <TouchableOpacity key={s} style={st.suggestionRow} onPress={() => { setShopName(s); setShowSuggestions(false); prefillFromLastVisit(s); }}>
                      <Ionicons name="time-outline" size={14} color={colors.textDisabled} style={{ marginRight: 6 }} />
                      <Text style={st.suggestionText}>{s}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              {/* Province + District: 2-column */}
              <View style={st.twoCol}>
                <View style={{ flex: 1 }}>
                  <Text style={[st.fieldLabel, { marginTop: 12 }]}>จังหวัด <Text style={st.req}>*</Text></Text>
                  <TouchableOpacity style={st.pickerBtn} onPress={() => { setPickerSearch(""); setShowProvincePicker(true); }}>
                    <Text style={province ? st.pickerText : st.pickerPlaceholder} numberOfLines={1}>{province || "เลือกจังหวัด"}</Text>
                    <Ionicons name="chevron-down" size={12} color={colors.textDisabled} />
                  </TouchableOpacity>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[st.fieldLabel, { marginTop: 12 }]}>
                    {isBangkok ? "เขต" : "อำเภอ"}
                    {isBangkok && <Text style={st.req}> *</Text>}
                  </Text>
                  <TouchableOpacity
                    style={st.pickerBtn}
                    onPress={() => { setPickerSearch(""); isBangkok ? setShowDistrictPicker(true) : setShowAmphoePicker(true); }}
                  >
                    <Text style={district ? st.pickerText : st.pickerPlaceholder} numberOfLines={1}>
                      {district || (isBangkok ? "เลือกเขต" : "เลือกอำเภอ")}
                    </Text>
                    <Ionicons name="chevron-down" size={12} color={colors.textDisabled} />
                  </TouchableOpacity>
                </View>
              </View>
              {/* Shop phone */}
              <Text style={[st.fieldLabel, { marginTop: 12 }]}>เบอร์โทรร้าน</Text>
              <TextInput
                style={st.inputField}
                value={shopPhone}
                onChangeText={setShopPhone}
                placeholder="กรอกเบอร์โทร (ไม่บังคับ)"
                placeholderTextColor={colors.textDisabled}
                keyboardType="phone-pad"
              />
              {/* Shop note */}
              <Text style={[st.fieldLabel, { marginTop: 12 }]}>รายละเอียดเพิ่มเติม</Text>
              <TextInput
                style={[st.textarea, { minHeight: 72 }]}
                value={shopNote}
                onChangeText={setShopNote}
                placeholder="ที่อยู่, จุดสังเกต, หมายเหตุร้าน..."
                placeholderTextColor={colors.textDisabled}
                multiline
                textAlignVertical="top"
              />
            </View>
          </View>
        </View>

        {/* ── Card 2: ประเภทการเยี่ยม ── */}
        <View style={[st.cardWrap, { marginTop: 10 }]}>
          <View style={st.card}>
            <View style={st.cardHeader}>
              <View style={[st.cardIconBox, { backgroundColor: "#eff6ff" }]}>
                <Ionicons name="time-outline" size={16} color="#3b82f6" />
              </View>
              <Text style={st.cardTitle}>ประเภทการเยี่ยม</Text>
            </View>
            <View style={st.cardBody}>
              {/* ทริป */}
              <View style={st.toggleRow}>
                <Text style={st.toggleLabel}>ทริป</Text>
                <View style={st.toggleGroup}>
                  {([ { key: "plan", label: "ตามแผน" }, { key: "off_plan", label: "นอกแผน" } ] as { key: TripType; label: string }[]).map(({ key, label }) => (
                    <TouchableOpacity key={key} style={[st.toggle, tripType === key && st.toggleOn]} onPress={() => setTripType(key)}>
                      <Text style={[st.toggleText, tripType === key && st.toggleTextOn]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              {/* ลูกค้า */}
              <View style={[st.toggleRow, { marginTop: 14 }]}>
                <Text style={st.toggleLabel}>ลูกค้า</Text>
                <View style={st.toggleGroup}>
                  {([ { key: "new", label: "ลูกค้าใหม่" }, { key: "existing", label: "ลูกค้าเก่า" } ] as { key: CustomerType; label: string }[]).map(({ key, label }) => (
                    <TouchableOpacity key={key} style={[st.toggle, customerType === key && st.toggleOn]} onPress={() => setCustomerType(key)}>
                      <Text style={[st.toggleText, customerType === key && st.toggleTextOn]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              {/* ภารกิจ */}
              <View style={[st.toggleRow, { marginTop: 14 }]}>
                <Text style={st.toggleLabel}>ภารกิจ</Text>
                <View style={st.toggleGroup}>
                  {([ { key: "tak", label: "เยี่ยมเยียน" }, { key: "dem", label: "เดม" }, { key: "tel", label: "โทร / LINE" } ] as { key: VisitType; label: string }[]).map(({ key, label }) => (
                    <TouchableOpacity key={key} style={[st.toggle, visitType === key && st.toggleOn]} onPress={() => setVisitType(key)}>
                      <Text style={[st.toggleText, visitType === key && st.toggleTextOn]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>
          </View>
        </View>

        {/* ── Card 3: ผลตอบรับ + Slip ── */}
        <View style={[st.cardWrap, { marginTop: 10 }]}>
          <View style={st.card}>
            <View style={st.cardHeader}>
              <View style={[st.cardIconBox, { backgroundColor: "#fefce8" }]}>
                <Ionicons name="pulse-outline" size={16} color="#ca8a04" />
              </View>
              <Text style={st.cardTitle}>ผลตอบรับ</Text>
            </View>
            <View style={st.cardBody}>
              {/* 3-column emoji result cards */}
              <View style={st.resultGrid}>
                {RESULT_OPTIONS.map(({ key, emoji, label }) => (
                  <TouchableOpacity
                    key={key}
                    style={[st.resultCard, result === key && st.resultCardActive]}
                    onPress={() => {
                      setResult(key);
                      if (key !== "buy") {
                        setOrderAmount(""); setQuotationImage(null);
                      }
                    }}
                    activeOpacity={0.8}
                  >
                    <Text style={st.resultEmoji}>{emoji}</Text>
                    <Text style={[st.resultLabel, result === key && st.resultLabelActive]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* เปิดบิล + ใบเสนอราคา — เมื่อผล = ซื้อ */}
              {result === "buy" && (
                <View style={{ marginTop: 14, gap: 12 }}>
                  <View>
                    <Text style={st.fieldLabel}>ประมาณการออเดอร์ (บาท) <Text style={st.req}>*</Text></Text>
                    <View style={st.inputRow}>
                      <Text style={st.bahtSign}>฿</Text>
                      <TextInput
                        style={st.inputText}
                        value={orderAmount}
                        onChangeText={setOrderAmount}
                        placeholder="ระบุยอดประมาณการ"
                        placeholderTextColor={colors.textDisabled}
                        keyboardType="numeric"
                      />
                    </View>
                  </View>
                  <View>
                    <Text style={st.fieldLabel}>แนบหลักฐาน <Text style={{ color: colors.textDisabled, fontWeight: "400" }}>(ถ้ามี)</Text></Text>
                    <TouchableOpacity onPress={pickQuotation} style={st.slipBox} activeOpacity={0.8}>
                      {quotationImage ? (
                        <Image source={{ uri: quotationImage.uri }} style={st.slipPreview} resizeMode="contain" />
                      ) : (
                        <View style={st.slipPlaceholder}>
                          <View style={st.slipIconWrap}>
                            <Ionicons name="document-outline" size={20} color={colors.primary} />
                          </View>
                          <Text style={st.slipUploadText}>แนบหลักฐาน</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                    {quotationImage && (
                      <TouchableOpacity onPress={() => setQuotationImage(null)} style={{ alignSelf: "flex-end", marginTop: 4 }}>
                        <Text style={{ fontSize: 17, color: colors.error }}>ลบรูป</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              )}
            </View>
          </View>
        </View>

        {/* ── Card 4: สรุปผล ── */}
        <View style={[st.cardWrap, { marginTop: 10 }]}>
          <View style={st.card}>
            <View style={st.cardHeader}>
              <View style={[st.cardIconBox, { backgroundColor: "#f5f3ff" }]}>
                <Ionicons name="pencil-outline" size={16} color="#8b5cf6" />
              </View>
              <Text style={st.cardTitle}>สรุปผล</Text>
            </View>
            <View style={st.cardBody}>
              <TextInput
                style={st.textarea}
                value={details}
                onChangeText={setDetails}
                placeholder="บันทึกสรุปผลเพิ่มเติม..."
                placeholderTextColor={colors.textDisabled}
                multiline
                textAlignVertical="top"
              />
            </View>
          </View>
        </View>

        {/* ── Card 5: รูปภาพ (3-column grid) ── */}
        <View style={[st.cardWrap, { marginTop: 10 }]}>
          <View style={st.card}>
            <View style={st.cardHeader}>
              <View style={[st.cardIconBox, { backgroundColor: "#fff7ed" }]}>
                <Ionicons name="image-outline" size={16} color="#ea580c" />
              </View>
              <Text style={st.cardTitle}>รูปภาพ <Text style={st.req}>*</Text></Text>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <View style={[st.imgCountBadge, filledCount >= MIN_IMAGES ? st.imgCountOk : st.imgCountWarn]}>
                  <Text style={[st.imgCountText, filledCount >= MIN_IMAGES ? st.imgCountTextOk : st.imgCountTextWarn]}>
                    {filledCount} / 6
                  </Text>
                </View>
              </View>
            </View>
            <View style={[st.cardBody, { paddingTop: 14 }]}>
              <View style={st.imgGrid}>
                {IMAGE_SLOTS.map((slot) => {
                  const img = slotImages[slot.key];
                  return img ? (
                    <TouchableOpacity key={slot.key} style={st.imgCellFilled} onPress={() => pickForSlot(slot.key)} activeOpacity={0.85}>
                      <Image source={{ uri: img.uri }} style={st.imgCellImage} />
                      <View style={st.imgCellOverlay}>
                        <Text style={st.imgCellOverlayText} numberOfLines={1}>{slot.label}</Text>
                      </View>
                      <View style={st.imgCheckBadge}>
                        <Ionicons name="checkmark" size={8} color="#fff" />
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity key={slot.key} style={st.imgCellEmpty} onPress={() => pickForSlot(slot.key)} activeOpacity={0.7}>
                      <View style={st.imgCellContent}>
                        <Ionicons name="camera-outline" size={18} color={colors.textDisabled} />
                        <Text style={st.imgSlotLabel} numberOfLines={2}>{slot.label}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={st.imgNote}>กดที่ช่องเพื่อเพิ่มรูป</Text>
            </View>
          </View>
        </View>

        {/* ── Submit button ── */}
        <View style={st.submitWrap}>
          <TouchableOpacity
            style={[st.submitBtn, !canSubmit && st.submitBtnOff]}
            onPress={handleSubmit}
            disabled={!canSubmit || loading}
            activeOpacity={0.88}
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Ionicons name="send-outline" size={18} color="#fff" />
                <Text style={st.submitText}>บันทึกการออกทริป</Text>
              </>
            )}
          </TouchableOpacity>
          {!canSubmit && <Text style={st.submitHint}>กรอกข้อมูลให้ครบเพื่อส่ง</Text>}
        </View>

        </ScrollView>
      </View>

      <Modal visible={showSuccess} transparent animationType="fade" onRequestClose={() => setShowSuccess(false)}>
        <View style={st.successOverlay}>
          <View style={st.successCard}>
            <View style={st.successCircle}>
              <Ionicons name="checkmark" size={40} color="#fff" />
            </View>
            <Text style={st.successTitle}>บันทึกสำเร็จ!</Text>
            {!!savedShop && <Text style={st.successShop}>{savedShop}</Text>}
            <Text style={st.successSub}>ข้อมูลการออกทริปถูกบันทึกแล้ว</Text>
            <TouchableOpacity style={st.successBtn} onPress={() => setShowSuccess(false)} activeOpacity={0.8}>
              <Text style={st.successBtnText}>ปิด</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <AppAlert {...appAlert} />

      <SearchPickerModal
        visible={showProvincePicker} title="เลือกจังหวัด" items={filteredProvinces}
        search={pickerSearch} onSearch={setPickerSearch}
        onSelect={(p) => { setProvince(p); setDistrict(""); setShowProvincePicker(false); }}
        onClose={() => setShowProvincePicker(false)}
      />
      <SearchPickerModal
        visible={showDistrictPicker} title="เลือกเขต (กรุงเทพฯ)" items={filteredDistricts}
        search={pickerSearch} onSearch={setPickerSearch}
        onSelect={(d) => { setDistrict(d); setShowDistrictPicker(false); }}
        onClose={() => setShowDistrictPicker(false)}
      />
      <SearchPickerModal
        visible={showAmphoePicker} title="เลือกอำเภอ" items={filteredAmphoes}
        search={pickerSearch} onSearch={setPickerSearch}
        onSelect={(a) => { setDistrict(a); setShowAmphoePicker(false); }}
        onClose={() => setShowAmphoePicker(false)}
      />
    </KeyboardAvoidingView>
  );
}

function SearchPickerModal({ visible, title, items, search, onSearch, onSelect, onClose }: {
  visible: boolean; title: string; items: string[];
  search: string; onSearch: (s: string) => void;
  onSelect: (item: string) => void; onClose: () => void;
}) {
  return (
    <Modal visible={visible} animationType="slide" transparent>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={modal.overlay}>
          <View style={modal.sheet}>
            <View style={modal.header}>
              <Text style={modal.title}>{title}</Text>
              <TouchableOpacity onPress={onClose}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <View style={modal.searchWrap}>
              <Ionicons name="search" size={16} color={colors.textDisabled} style={{ marginRight: 8 }} />
              <TextInput style={modal.searchInput} value={search} onChangeText={onSearch}
                placeholder="ค้นหา..." placeholderTextColor={colors.textDisabled} />
            </View>
            <FlatList
              data={items} keyExtractor={(item) => item}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <TouchableOpacity style={modal.item} onPress={() => onSelect(item)}>
                  <Text style={modal.itemText}>{item}</Text>
                </TouchableOpacity>
              )}
              ItemSeparatorComponent={() => <View style={modal.separator} />}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },

  // GPS Banner
  gpsBanner: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: "#16a34a", paddingHorizontal: 16, paddingVertical: 12,
  },
  gpsIconCircle: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  gpsLabel: {
    fontSize: 15, color: "rgba(255,255,255,0.65)", fontWeight: "600",
    textTransform: "uppercase", letterSpacing: 0.5,
  },
  gpsCoords: { fontSize: 17, color: "#fff", fontWeight: "700", marginTop: 1 },
  gpsRefreshBtn: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },

  // Progress Steps
  stepsWrap: {
    backgroundColor: colors.surface,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    borderBottomWidth: 1, borderBottomColor: colors.borderLight,
  },
  stepsRow: { flexDirection: "row", alignItems: "center" },
  stepCol: { flex: 1, alignItems: "center", gap: 4 },
  stepCircle: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  stepCircleFilled: { backgroundColor: colors.primary },
  stepCircleGrey: { backgroundColor: colors.borderLight },
  stepNum: { fontSize: 16, fontWeight: "800" },
  stepNumFilled: { color: "#fff" },
  stepNumGrey: { color: colors.textDisabled },
  stepLabel: { fontSize: 14, fontWeight: "700", textAlign: "center" },
  stepLabelFilled: { color: colors.primaryDark },
  stepLabelGrey: { color: colors.textDisabled },
  stepLine: { flex: 1, height: 2, borderRadius: 2, marginBottom: 14 },
  stepLineFilled: { backgroundColor: colors.primary },
  stepLineGrey: { backgroundColor: colors.borderLight },
  stepCircleCurrent: { backgroundColor: "#fff", borderWidth: 2, borderColor: colors.primary },
  stepNumCurrent: { color: colors.primary },
  stepLabelCurrent: { color: colors.primary },

  // Cards
  cardWrap: { paddingHorizontal: 14, marginTop: 12 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius["3xl"],
    borderWidth: 1, borderColor: colors.borderLight,
    overflow: "hidden",
    ...shadows.card,
  },
  cardHeader: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: colors.borderLight,
  },
  cardIconBox: { width: 30, height: 30, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  cardTitle: { fontSize: 18, fontWeight: "800", color: colors.textPrimary },
  cardBody: { paddingHorizontal: 16, paddingVertical: 14 },

  // Fields
  fieldLabel: {
    fontSize: 15, fontWeight: "700", color: colors.textDisabled,
    textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 7,
  },
  req: { color: colors.error },
  inputRow: {
    flexDirection: "row", alignItems: "center",
    borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.surface,
  },
  inputFocused: { borderColor: colors.primary },
  inputText: { flex: 1, fontSize: 19, fontWeight: "500", color: colors.textPrimary },
  bahtSign: { fontSize: 20, fontWeight: "800", color: colors.textMuted, marginRight: 6 },

  suggestionBox: {
    borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.md, backgroundColor: colors.surface,
    marginTop: 2, overflow: "hidden",
  },
  suggestionRow: {
    flexDirection: "row", alignItems: "center",
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: colors.borderLight,
  },
  suggestionText: { fontSize: 19, color: colors.textSecondary },

  twoCol: { flexDirection: "row", gap: 10 },
  pickerBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.surface,
  },
  pickerText: { fontSize: 18, fontWeight: "600", color: colors.textPrimary, flex: 1 },
  pickerPlaceholder: { fontSize: 18, color: colors.textDisabled, flex: 1 },

  // Toggle pills
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  toggleLabel: { fontSize: 17, fontWeight: "700", color: colors.textSecondary },
  toggleGroup: { flexDirection: "row", gap: 6 },
  toggle: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.full,
    borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.bg,
  },
  toggleOn: { backgroundColor: colors.primary, borderColor: "transparent" },
  toggleText: { fontSize: 17, fontWeight: "700", color: colors.textMuted },
  toggleTextOn: { color: "#fff" },

  // Result emoji cards
  resultGrid: { flexDirection: "row", gap: 8 },
  resultCard: {
    flex: 1, alignItems: "center", paddingVertical: 12, paddingHorizontal: 8,
    borderRadius: radius.md, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.surface,
  },
  resultCardActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  resultEmoji: { fontSize: 21, marginBottom: 4 },
  resultLabel: { fontSize: 17, fontWeight: "800", color: colors.textMuted },
  resultLabelActive: { color: colors.primaryDark },

  // Slip
  slipBox: {
    borderWidth: 2, borderColor: colors.primaryBorder, borderStyle: "dashed",
    borderRadius: radius.lg, backgroundColor: colors.primaryLight,
    minHeight: 100, overflow: "hidden",
  },
  slipPreview: { width: "100%", height: 180 },
  slipPlaceholder: { alignItems: "center", justifyContent: "center", gap: 6, padding: 20 },
  slipIconWrap: {
    width: 42, height: 42, borderRadius: 21,
    backgroundColor: colors.surface, alignItems: "center", justifyContent: "center",
    ...shadows.card,
  },
  slipUploadText: { fontSize: 18, fontWeight: "700", color: colors.primaryDark },
  slipUploadSub: { fontSize: 16, color: colors.textMuted },

  inputField: {
    borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 19, fontWeight: "500",
    color: colors.textPrimary, backgroundColor: colors.surface,
  },

  // Textarea
  textarea: {
    borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md,
    padding: 12, minHeight: 78, fontSize: 19, fontWeight: "500",
    color: colors.textSecondary, backgroundColor: colors.bg,
  },

  // Image grid (3-column square)
  imgGrid: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  imgCellFilled: {
    width: "31.5%", aspectRatio: 1,
    borderRadius: radius.md, overflow: "hidden",
    position: "relative",
    borderWidth: 2, borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
  imgCellImage: { width: "100%", height: "100%" },
  imgCellOverlay: {
    position: "absolute", bottom: 0, left: 0, right: 0,
    backgroundColor: "rgba(0,0,0,0.45)", paddingHorizontal: 6, paddingVertical: 3,
  },
  imgCellOverlayText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  imgCheckBadge: {
    position: "absolute", top: 4, right: 4,
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: colors.primary,
    alignItems: "center", justifyContent: "center",
  },
  imgCellEmpty: {
    width: "31.5%", aspectRatio: 1,
    borderRadius: radius.md,
    borderWidth: 1.5, borderColor: colors.borderDashed, borderStyle: "dashed",
    backgroundColor: colors.bg,
    overflow: "hidden",
  },
  imgCellContent: {
    flex: 1, alignItems: "center", justifyContent: "center", gap: 4,
  },
  imgSlotLabel: { fontSize: 14, fontWeight: "700", color: colors.textDisabled, textAlign: "center", paddingHorizontal: 4, marginTop: 2 },
  imgCountBadge: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.full },
  imgCountOk: { backgroundColor: colors.successBg, borderWidth: 1, borderColor: colors.primaryBorder },
  imgCountWarn: { backgroundColor: colors.errorBg, borderWidth: 1, borderColor: "#fecaca" },
  imgCountText: { fontSize: 15, fontWeight: "800" },
  imgCountTextOk: { color: colors.primaryDark },
  imgCountTextWarn: { color: colors.error },
  imgNote: { marginTop: 10, fontSize: 15, color: colors.textDisabled, textAlign: "center", fontWeight: "500" },

  // Submit
  submitWrap: { paddingHorizontal: 14, marginTop: 14, marginBottom: 6 },
  submitBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10,
    backgroundColor: colors.primary, borderRadius: radius["3xl"], paddingVertical: 16,
  },
  submitBtnOff: { opacity: 0.4 },
  submitText: { color: "#fff", fontWeight: "800", fontSize: 20, letterSpacing: -0.2 },
  submitHint: { textAlign: "center", marginTop: 8, fontSize: 16, color: colors.textDisabled, fontWeight: "500" },

  // Success modal
  successOverlay: {
    flex: 1, backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center", justifyContent: "center", padding: 32,
  },
  successCard: {
    backgroundColor: "#fff", borderRadius: 24, padding: 32,
    alignItems: "center", width: "100%", maxWidth: 320,
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 20, elevation: 10,
  },
  successCircle: {
    width: 80, height: 80, borderRadius: 40,
    backgroundColor: colors.primary,
    alignItems: "center", justifyContent: "center", marginBottom: 20,
  },
  successTitle: {
    fontSize: 25, fontWeight: "800", color: colors.textPrimary,
    marginBottom: 6, letterSpacing: -0.5,
  },
  successShop: {
    fontSize: 20, fontWeight: "700", color: colors.primary,
    marginBottom: 6, textAlign: "center",
  },
  successSub: {
    fontSize: 18, color: colors.textMuted, marginBottom: 24, textAlign: "center",
  },
  successBtn: {
    backgroundColor: colors.primary, borderRadius: 12,
    paddingVertical: 12, paddingHorizontal: 40,
  },
  successBtnText: { color: "#fff", fontWeight: "700", fontSize: 20 },
});

const modal = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: "80%" },
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 20, paddingVertical: 16,
    borderBottomWidth: 1, borderBottomColor: colors.borderLight,
  },
  title: { fontSize: 21, fontWeight: "700", color: colors.textPrimary },
  searchWrap: {
    flexDirection: "row", alignItems: "center",
    margin: 12, paddingHorizontal: 12, paddingVertical: 8,
    backgroundColor: colors.bg, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.border,
  },
  searchInput: { flex: 1, fontSize: 19, color: colors.textPrimary },
  item: { paddingHorizontal: 20, paddingVertical: 14 },
  itemText: { fontSize: 20, color: colors.textPrimary },
  separator: { height: 1, backgroundColor: colors.borderLight },
});
