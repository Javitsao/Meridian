import { haversineKm } from './geo.js';
import type { FlightAirportInfo, FlightScheduleInfo } from './types.js';

export interface AirlineReference {
  icao: string;
  iata?: string;
  en: string;
  zhTW: string;
  zhCN: string;
  ja: string;
  country?: string;
}

/**
 * Built-in zero-dependency ICAO 3-letter airline reference table covering major global
 * passenger, regional, and cargo carriers for instant offline/live callsign decoding.
 */
export const AIRLINE_BY_ICAO: Readonly<Record<string, AirlineReference>> = {
  // Taiwan & East Asia
  EVA: { icao: 'EVA', iata: 'BR', en: 'EVA Air', zhTW: '長榮航空', zhCN: '长荣航空', ja: 'エバー航空', country: 'Taiwan' },
  CAL: { icao: 'CAL', iata: 'CI', en: 'China Airlines', zhTW: '中華航空', zhCN: '中华航空', ja: 'チャイナエアライン', country: 'Taiwan' },
  SJX: { icao: 'SJX', iata: 'JX', en: 'STARLUX Airlines', zhTW: '星宇航空', zhCN: '星宇航空', ja: 'スターラックス航空', country: 'Taiwan' },
  TTW: { icao: 'TTW', iata: 'IT', en: 'Tigerair Taiwan', zhTW: '台灣虎航', zhCN: '台湾虎航', ja: 'タイガーエア台湾', country: 'Taiwan' },
  UIA: { icao: 'UIA', iata: 'B7', en: 'UNI Air', zhTW: '立榮航空', zhCN: '立荣航空', ja: 'ユニー航空', country: 'Taiwan' },
  MDA: { icao: 'MDA', iata: 'AE', en: 'Mandarin Airlines', zhTW: '華信航空', zhCN: '华信航空', ja: 'マンダリン航空', country: 'Taiwan' },
  DAC: { icao: 'DAC', iata: 'DA', en: 'Daily Air', zhTW: '德安航空', zhCN: '德安航空', ja: 'デイリーエア', country: 'Taiwan' },
  ANA: { icao: 'ANA', iata: 'NH', en: 'All Nippon Airways', zhTW: '全日空', zhCN: '全日空', ja: '全日本空輸 (ANA)', country: 'Japan' },
  JAL: { icao: 'JAL', iata: 'JL', en: 'Japan Airlines', zhTW: '日本航空', zhCN: '日本航空', ja: '日本航空 (JAL)', country: 'Japan' },
  APJ: { icao: 'APJ', iata: 'MM', en: 'Peach Aviation', zhTW: '樂桃航空', zhCN: '乐桃航空', ja: 'ピーチ・アビエーション', country: 'Japan' },
  JJP: { icao: 'JJP', iata: 'GK', en: 'Jetstar Japan', zhTW: '捷星日本航空', zhCN: '捷星日本航空', ja: 'ジェットスター・ジャパン', country: 'Japan' },
  SKY: { icao: 'SKY', iata: 'BC', en: 'Skymark Airlines', zhTW: '天馬航空', zhCN: '天马航空', ja: 'スカイマーク', country: 'Japan' },
  TZP: { icao: 'TZP', iata: 'ZG', en: 'ZIPAIR Tokyo', zhTW: 'ZIPAIR 東京', zhCN: 'ZIPAIR 东京', ja: 'ZIPAIR Tokyo', country: 'Japan' },
  NCA: { icao: 'NCA', iata: 'KZ', en: 'Nippon Cargo Airlines', zhTW: '日本貨物航空', zhCN: '日本货物航空', ja: '日本貨物航空', country: 'Japan' },
  CPA: { icao: 'CPA', iata: 'CX', en: 'Cathay Pacific', zhTW: '國泰航空', zhCN: '国泰航空', ja: 'キャセイパシフィック航空', country: 'Hong Kong' },
  HKE: { icao: 'HKE', iata: 'UO', en: 'HK Express', zhTW: '香港快運', zhCN: '香港快运', ja: '香港エクスプレス', country: 'Hong Kong' },
  CRK: { icao: 'CRK', iata: 'HX', en: 'Hong Kong Airlines', zhTW: '香港航空', zhCN: '香港航空', ja: '香港航空', country: 'Hong Kong' },
  HGB: { icao: 'HGB', iata: 'HB', en: 'Greater Bay Airlines', zhTW: '大灣區航空', zhCN: '大湾区航空', ja: 'グレーターベイ航空', country: 'Hong Kong' },
  AMU: { icao: 'AMU', iata: 'NX', en: 'Air Macau', zhTW: '澳門航空', zhCN: '澳门航空', ja: 'マカオ航空', country: 'Macau' },
  KAL: { icao: 'KAL', iata: 'KE', en: 'Korean Air', zhTW: '大韓航空', zhCN: '大韩航空', ja: '大韓航空', country: 'South Korea' },
  AAR: { icao: 'AAR', iata: 'OZ', en: 'Asiana Airlines', zhTW: '韓亞航空', zhCN: '韩亚航空', ja: 'アシアナ航空', country: 'South Korea' },
  JNA: { icao: 'JNA', iata: 'LJ', en: 'Jin Air', zhTW: '真航空', zhCN: '真航空', ja: 'ジンエアー', country: 'South Korea' },
  JJA: { icao: 'JJA', iata: '7C', en: 'Jeju Air', zhTW: '濟州航空', zhCN: '济州航空', ja: 'チェジュ航空', country: 'South Korea' },
  TWB: { icao: 'TWB', iata: 'TW', en: "T'way Air", zhTW: '德威航空', zhCN: '德威航空', ja: 'ティーウェイ航空', country: 'South Korea' },
  ABL: { icao: 'ABL', iata: 'BX', en: 'Air Busan', zhTW: '釜山航空', zhCN: '釜山航空', ja: 'エアプサン', country: 'South Korea' },
  CCA: { icao: 'CCA', iata: 'CA', en: 'Air China', zhTW: '中國國際航空', zhCN: '中国国际航空', ja: '中国国際航空', country: 'China' },
  CES: { icao: 'CES', iata: 'MU', en: 'China Eastern Airlines', zhTW: '中國東方航空', zhCN: '中国东方航空', ja: '中国東方航空', country: 'China' },
  CSN: { icao: 'CSN', iata: 'CZ', en: 'China Southern Airlines', zhTW: '中國南方航空', zhCN: '中国南方航空', ja: '中国南方航空', country: 'China' },
  CHH: { icao: 'CHH', iata: 'HU', en: 'Hainan Airlines', zhTW: '海南航空', zhCN: '海南航空', ja: '海南航空', country: 'China' },
  CXA: { icao: 'CXA', iata: 'MF', en: 'XiamenAir', zhTW: '廈門航空', zhCN: '厦门航空', ja: '厦門航空', country: 'China' },
  CSZ: { icao: 'CSZ', iata: 'ZH', en: 'Shenzhen Airlines', zhTW: '深圳航空', zhCN: '深圳航空', ja: '深圳航空', country: 'China' },
  CSC: { icao: 'CSC', iata: '3U', en: 'Sichuan Airlines', zhTW: '四川航空', zhCN: '四川航空', ja: '四川航空', country: 'China' },
  DKH: { icao: 'DKH', iata: 'HO', en: 'Juneyao Air', zhTW: '吉祥航空', zhCN: '吉祥航空', ja: '吉祥航空', country: 'China' },
  CQH: { icao: 'CQH', iata: '9C', en: 'Spring Airlines', zhTW: '春秋航空', zhCN: '春秋航空', ja: '春秋航空', country: 'China' },
  CKK: { icao: 'CKK', iata: 'CK', en: 'China Cargo Airlines', zhTW: '中國貨運航空', zhCN: '中国货运航空', ja: '中国貨運航空', country: 'China' },
  CSS: { icao: 'CSS', iata: 'O3', en: 'SF Airlines', zhTW: '順豐航空', zhCN: '顺丰航空', ja: '順豊航空', country: 'China' },
  // Southeast & South Asia & Oceania
  SIA: { icao: 'SIA', iata: 'SQ', en: 'Singapore Airlines', zhTW: '新加坡航空', zhCN: '新加坡航空', ja: 'シンガポール航空', country: 'Singapore' },
  TGW: { icao: 'TGW', iata: 'TR', en: 'Scoot', zhTW: '酷航', zhCN: '酷航', ja: 'スクート', country: 'Singapore' },
  MAS: { icao: 'MAS', iata: 'MH', en: 'Malaysia Airlines', zhTW: '馬來西亞航空', zhCN: '马来西亚航空', ja: 'マレーシア航空', country: 'Malaysia' },
  AXM: { icao: 'AXM', iata: 'AK', en: 'AirAsia', zhTW: '亞洲航空', zhCN: '亚洲航空', ja: 'エアアジア', country: 'Malaysia' },
  XAX: { icao: 'XAX', iata: 'D7', en: 'AirAsia X', zhTW: '全亞洲航空', zhCN: '全亚洲航空', ja: 'エアアジアX', country: 'Malaysia' },
  THA: { icao: 'THA', iata: 'TG', en: 'Thai Airways', zhTW: '泰國航空', zhCN: '泰国航空', ja: 'タイ国際航空', country: 'Thailand' },
  AIQ: { icao: 'AIQ', iata: 'FD', en: 'Thai AirAsia', zhTW: '泰國亞洲航空', zhCN: '泰国亚洲航空', ja: 'タイ・エアアジア', country: 'Thailand' },
  HVN: { icao: 'HVN', iata: 'VN', en: 'Vietnam Airlines', zhTW: '越南航空', zhCN: '越南航空', ja: 'ベトナム航空', country: 'Vietnam' },
  VJC: { icao: 'VJC', iata: 'VJ', en: 'VietJet Air', zhTW: '越捷航空', zhCN: '越捷航空', ja: 'ベトジェットエア', country: 'Vietnam' },
  PAL: { icao: 'PAL', iata: 'PR', en: 'Philippine Airlines', zhTW: '菲律賓航空', zhCN: '菲律宾航空', ja: 'フィリピン航空', country: 'Philippines' },
  CEB: { icao: 'CEB', iata: '5J', en: 'Cebu Pacific', zhTW: '宿霧太平洋航空', zhCN: '宿务太平洋航空', ja: 'セブパシフィック航空', country: 'Philippines' },
  GIA: { icao: 'GIA', iata: 'GA', en: 'Garuda Indonesia', zhTW: '印尼鷹航', zhCN: '印尼鹰航', ja: 'ガルーダ・インドネシア航空', country: 'Indonesia' },
  LNI: { icao: 'LNI', iata: 'JT', en: 'Lion Air', zhTW: '獅子航空', zhCN: '狮子航空', ja: 'ライオン・エア', country: 'Indonesia' },
  AIC: { icao: 'AIC', iata: 'AI', en: 'Air India', zhTW: '印度航空', zhCN: '印度航空', ja: 'エア・インディア', country: 'India' },
  IGO: { icao: 'IGO', iata: '6E', en: 'IndiGo', zhTW: '靛藍航空 (IndiGo)', zhCN: '靛蓝航空 (IndiGo)', ja: 'インディゴ', country: 'India' },
  QFA: { icao: 'QFA', iata: 'QF', en: 'Qantas', zhTW: '澳洲航空', zhCN: '澳洲航空', ja: 'カンタス航空', country: 'Australia' },
  JST: { icao: 'JST', iata: 'JQ', en: 'Jetstar Airways', zhTW: '捷星航空', zhCN: '捷星航空', ja: 'ジェットスター航空', country: 'Australia' },
  VOZ: { icao: 'VOZ', iata: 'VA', en: 'Virgin Australia', zhTW: '維珍澳洲航空', zhCN: '维珍澳洲航空', ja: 'ヴァージン・オーストラリア', country: 'Australia' },
  ANZ: { icao: 'ANZ', iata: 'NZ', en: 'Air New Zealand', zhTW: '紐西蘭航空', zhCN: '新西兰航空', ja: 'ニュージーランド航空', country: 'New Zealand' },
  // Middle East
  UAE: { icao: 'UAE', iata: 'EK', en: 'Emirates', zhTW: '阿聯酋航空', zhCN: '阿联酋航空', ja: 'エミレーツ航空', country: 'United Arab Emirates' },
  QTR: { icao: 'QTR', iata: 'QR', en: 'Qatar Airways', zhTW: '卡達航空', zhCN: '卡塔尔航空', ja: 'カタール航空', country: 'Qatar' },
  ETD: { icao: 'ETD', iata: 'EY', en: 'Etihad Airways', zhTW: '阿提哈德航空', zhCN: '阿提哈德航空', ja: 'エティハド航空', country: 'United Arab Emirates' },
  THY: { icao: 'THY', iata: 'TK', en: 'Turkish Airlines', zhTW: '土耳其航空', zhCN: '土耳其航空', ja: 'ターキッシュ エアラインズ', country: 'Turkey' },
  SVA: { icao: 'SVA', iata: 'SV', en: 'Saudia', zhTW: '沙烏地航空', zhCN: '沙特航空', ja: 'サウディア', country: 'Saudi Arabia' },
  FDB: { icao: 'FDB', iata: 'FZ', en: 'flydubai', zhTW: '杜拜航空', zhCN: '迪拜航空', ja: 'フライドバイ', country: 'United Arab Emirates' },
  // Europe
  BAW: { icao: 'BAW', iata: 'BA', en: 'British Airways', zhTW: '英國航空', zhCN: '英国航空', ja: 'ブリティッシュ・エアウェイズ', country: 'United Kingdom' },
  VIR: { icao: 'VIR', iata: 'VS', en: 'Virgin Atlantic', zhTW: '維珍航空', zhCN: '维珍航空', ja: 'ヴァージン・アトランティック航空', country: 'United Kingdom' },
  EZY: { icao: 'EZY', iata: 'U2', en: 'easyJet', zhTW: '易捷航空', zhCN: '易捷航空', ja: 'イージージェット', country: 'United Kingdom' },
  RYR: { icao: 'RYR', iata: 'FR', en: 'Ryanair', zhTW: '瑞安航空', zhCN: '瑞安航空', ja: 'ライアンエアー', country: 'Ireland' },
  EIN: { icao: 'EIN', iata: 'EI', en: 'Aer Lingus', zhTW: '愛爾蘭航空', zhCN: '爱尔兰航空', ja: 'エアリンガス', country: 'Ireland' },
  DLH: { icao: 'DLH', iata: 'LH', en: 'Lufthansa', zhTW: '漢莎航空', zhCN: '汉莎航空', ja: 'ルフトハンザドイツ航空', country: 'Germany' },
  EWG: { icao: 'EWG', iata: 'EW', en: 'Eurowings', zhTW: '歐洲之翼', zhCN: '欧洲之翼', ja: 'ユーロウイングス', country: 'Germany' },
  CFG: { icao: 'CFG', iata: 'DE', en: 'Condor', zhTW: '神鷹航空', zhCN: '神鹰航空', ja: 'コンドル航空', country: 'Germany' },
  AFR: { icao: 'AFR', iata: 'AF', en: 'Air France', zhTW: '法國航空', zhCN: '法国航空', ja: 'エールフランス', country: 'France' },
  KLM: { icao: 'KLM', iata: 'KL', en: 'KLM Royal Dutch Airlines', zhTW: '荷蘭皇家航空', zhCN: '荷兰皇家航空', ja: 'KLMオランダ航空', country: 'Netherlands' },
  SWR: { icao: 'SWR', iata: 'LX', en: 'SWISS', zhTW: '瑞士國際航空', zhCN: '瑞士国际航空', ja: 'スイス インターナショナル エアラインズ', country: 'Switzerland' },
  AUA: { icao: 'AUA', iata: 'OS', en: 'Austrian Airlines', zhTW: '奧地利航空', zhCN: '奥地利航空', ja: 'オーストリア航空', country: 'Austria' },
  IBE: { icao: 'IBE', iata: 'IB', en: 'Iberia', zhTW: '伊比利亞航空', zhCN: '伊比利亚航空', ja: 'イベリア航空', country: 'Spain' },
  VLG: { icao: 'VLG', iata: 'VY', en: 'Vueling', zhTW: '伏林航空', zhCN: '伏林航空', ja: 'ブエリング航空', country: 'Spain' },
  ITY: { icao: 'ITY', iata: 'AZ', en: 'ITA Airways', zhTW: '義大利航空 (ITA)', zhCN: '意大利航空 (ITA)', ja: 'ITAエアウェイズ', country: 'Italy' },
  SAS: { icao: 'SAS', iata: 'SK', en: 'Scandinavian Airlines', zhTW: '北歐航空', zhCN: '北欧航空', ja: 'スカンジナビア航空', country: 'Sweden' },
  FIN: { icao: 'FIN', iata: 'AY', en: 'Finnair', zhTW: '芬蘭航空', zhCN: '芬兰航空', ja: 'フィンエアー', country: 'Finland' },
  TAP: { icao: 'TAP', iata: 'TP', en: 'TAP Air Portugal', zhTW: '葡萄牙航空', zhCN: '葡萄牙航空', ja: 'TAPポルトガル航空', country: 'Portugal' },
  LOT: { icao: 'LOT', iata: 'LO', en: 'LOT Polish Airlines', zhTW: '波蘭航空', zhCN: '波兰航空', ja: 'LOTポーランド航空', country: 'Poland' },
  WZZ: { icao: 'WZZ', iata: 'W6', en: 'Wizz Air', zhTW: '威茲航空', zhCN: '威兹航空', ja: 'ウィズエアー', country: 'Hungary' },
  NAX: { icao: 'NAX', iata: 'DY', en: 'Norwegian Air Shuttle', zhTW: '挪威航空', zhCN: '挪威航空', ja: 'ノルウェー・エアシャトル', country: 'Norway' },
  BEL: { icao: 'BEL', iata: 'SN', en: 'Brussels Airlines', zhTW: '布魯塞爾航空', zhCN: '布鲁塞尔航空', ja: 'ブリュッセル航空', country: 'Belgium' },
  AFL: { icao: 'AFL', iata: 'SU', en: 'Aeroflot', zhTW: '俄羅斯航空', zhCN: '俄罗斯航空', ja: 'アエロフロート', country: 'Russia' },
  // North & South America
  UAL: { icao: 'UAL', iata: 'UA', en: 'United Airlines', zhTW: '聯合航空', zhCN: '联合航空', ja: 'ユナイテッド航空', country: 'United States' },
  DAL: { icao: 'DAL', iata: 'DL', en: 'Delta Air Lines', zhTW: '達美航空', zhCN: '达美航空', ja: 'デルタ航空', country: 'United States' },
  AAL: { icao: 'AAL', iata: 'AA', en: 'American Airlines', zhTW: '美國航空', zhCN: '美国航空', ja: 'アメリカン航空', country: 'United States' },
  SWA: { icao: 'SWA', iata: 'WN', en: 'Southwest Airlines', zhTW: '西南航空', zhCN: '西南航空', ja: 'サウスウエスト航空', country: 'United States' },
  ASA: { icao: 'ASA', iata: 'AS', en: 'Alaska Airlines', zhTW: '阿拉斯加航空', zhCN: '阿拉斯加航空', ja: 'アラスカ航空', country: 'United States' },
  JBU: { icao: 'JBU', iata: 'B6', en: 'JetBlue Airways', zhTW: '捷藍航空', zhCN: '捷蓝航空', ja: 'ジェットブルー航空', country: 'United States' },
  NKS: { icao: 'NKS', iata: 'NK', en: 'Spirit Airlines', zhTW: '精神航空', zhCN: '精神航空', ja: 'スピリット航空', country: 'United States' },
  FFT: { icao: 'FFT', iata: 'F9', en: 'Frontier Airlines', zhTW: '邊疆航空', zhCN: '边疆航空', ja: 'フロンティア航空', country: 'United States' },
  HAL: { icao: 'HAL', iata: 'HA', en: 'Hawaiian Airlines', zhTW: '夏威夷航空', zhCN: '夏威夷航空', ja: 'ハワイアン航空', country: 'United States' },
  SKW: { icao: 'SKW', iata: 'OO', en: 'SkyWest Airlines', zhTW: '天西航空', zhCN: '天西航空', ja: 'スカイウェスト航空', country: 'United States' },
  RPA: { icao: 'RPA', iata: 'YX', en: 'Republic Airways', zhTW: '共和航空', zhCN: '共和航空', ja: 'リパブリック航空', country: 'United States' },
  ENY: { icao: 'ENY', iata: 'MQ', en: 'Envoy Air', zhTW: '特使航空', zhCN: '特使航空', ja: 'エンヴォイ・エア', country: 'United States' },
  ACA: { icao: 'ACA', iata: 'AC', en: 'Air Canada', zhTW: '加拿大航空', zhCN: '加拿大航空', ja: 'エア・カナダ', country: 'Canada' },
  WJA: { icao: 'WJA', iata: 'WS', en: 'WestJet', zhTW: '西捷航空', zhCN: '西捷航空', ja: 'ウエストジェット航空', country: 'Canada' },
  AMX: { icao: 'AMX', iata: 'AM', en: 'Aeromexico', zhTW: '墨西哥國際航空', zhCN: '墨西哥国际航空', ja: 'アエロメヒコ航空', country: 'Mexico' },
  LAN: { icao: 'LAN', iata: 'LA', en: 'LATAM Airlines', zhTW: '南美航空 (LATAM)', zhCN: '南美航空 (LATAM)', ja: 'LATAM航空', country: 'Chile' },
  TAM: { icao: 'TAM', iata: 'JJ', en: 'LATAM Brasil', zhTW: '巴西天馬航空 (LATAM)', zhCN: '巴西天马航空 (LATAM)', ja: 'LATAM ブラジル', country: 'Brazil' },
  AZU: { icao: 'AZU', iata: 'AD', en: 'Azul Brazilian Airlines', zhTW: '藍色巴西航空', zhCN: '蓝色巴西航空', ja: 'アズールブラジル航空', country: 'Brazil' },
  GLO: { icao: 'GLO', iata: 'G3', en: 'GOL Linhas Aéreas', zhTW: '高爾航空', zhCN: '高尔航空', ja: 'ゴル航空', country: 'Brazil' },
  AVA: { icao: 'AVA', iata: 'AV', en: 'Avianca', zhTW: '哥倫比亞航空', zhCN: '哥伦比亚航空', ja: 'アビアンカ航空', country: 'Colombia' },
  // Global Cargo & Express
  FDX: { icao: 'FDX', iata: 'FX', en: 'FedEx Express', zhTW: '聯邦快遞貨運', zhCN: '联邦快递货运', ja: 'フェデックス・エクスプレス', country: 'United States' },
  UPS: { icao: 'UPS', iata: '5X', en: 'UPS Airlines', zhTW: '優比速貨運 (UPS)', zhCN: '联合包裹货运 (UPS)', ja: 'UPS航空', country: 'United States' },
  GTI: { icao: 'GTI', iata: '5Y', en: 'Atlas Air', zhTW: '阿特拉斯貨運航空', zhCN: '阿特拉斯货运航空', ja: 'アトラス航空', country: 'United States' },
  CLX: { icao: 'CLX', iata: 'CV', en: 'Cargolux', zhTW: '盧森堡貨運航空', zhCN: '卢森堡货运航空', ja: 'カーゴルックス航空', country: 'Luxembourg' },
  DHK: { icao: 'DHK', iata: 'D0', en: 'DHL Air UK', zhTW: 'DHL 貨運航空', zhCN: 'DHL 货运航空', ja: 'DHLエア', country: 'United Kingdom' },
  BCS: { icao: 'BCS', iata: 'QY', en: 'European Air Transport (DHL)', zhTW: 'DHL 歐洲貨運', zhCN: 'DHL 欧洲货运', ja: 'DHL ヨーロッパ', country: 'Germany' },
  GEC: { icao: 'GEC', iata: 'LH', en: 'Lufthansa Cargo', zhTW: '漢莎貨運航空', zhCN: '汉莎货运航空', ja: 'ルフトハンザ・カーゴ', country: 'Germany' },
  BOX: { icao: 'BOX', iata: '3S', en: 'AeroLogic', zhTW: '漢莎DHL貨運 (AeroLogic)', zhCN: '德国逻辑货运 (AeroLogic)', ja: 'アエロロジック', country: 'Germany' },
  CKS: { icao: 'CKS', iata: 'K4', en: 'Kalitta Air', zhTW: '卡利塔貨運航空', zhCN: '卡利塔货运航空', ja: 'カリッタ・エア', country: 'United States' },
  PAC: { icao: 'PAC', iata: 'PO', en: 'Polar Air Cargo', zhTW: '博立貨運航空', zhCN: '博立货运航空', ja: 'ポーラーエアカーゴ', country: 'United States' },
  SQC: { icao: 'SQC', iata: 'SQ', en: 'Singapore Airlines Cargo', zhTW: '新加坡貨運航空', zhCN: '新加坡货运航空', ja: 'シンガポール航空カーゴ', country: 'Singapore' },
  // Africa
  ETH: { icao: 'ETH', iata: 'ET', en: 'Ethiopian Airlines', zhTW: '衣索比亞航空', zhCN: '埃塞俄比亚航空', ja: 'エチオピア航空', country: 'Ethiopia' },
  MSR: { icao: 'MSR', iata: 'MS', en: 'EgyptAir', zhTW: '埃及航空', zhCN: '埃及航空', ja: 'エジプト航空', country: 'Egypt' },
  SAA: { icao: 'SAA', iata: 'SA', en: 'South African Airways', zhTW: '南非航空', zhCN: '南非航空', ja: '南アフリカ航空', country: 'South Africa' },
  RAM: { icao: 'RAM', iata: 'AT', en: 'Royal Air Maroc', zhTW: '摩洛哥皇家航空', zhCN: '摩洛哥皇家航空', ja: 'ロイヤル・エア・モロッコ', country: 'Morocco' },
};

/**
 * Built-in ICAO aircraft type designator -> full commercial manufacturer & model name table.
 */
export const AIRCRAFT_MODEL_BY_ICAO: Readonly<Record<string, string>> = {
  // Airbus
  A220: 'Airbus A220',
  BCS1: 'Airbus A220-100',
  BCS3: 'Airbus A220-300',
  A318: 'Airbus A318',
  A319: 'Airbus A319',
  A19N: 'Airbus A319neo',
  A320: 'Airbus A320',
  A20N: 'Airbus A320neo',
  A321: 'Airbus A321',
  A21N: 'Airbus A321neo',
  A332: 'Airbus A330-200',
  A333: 'Airbus A330-300',
  A338: 'Airbus A330-800neo',
  A339: 'Airbus A330-900neo',
  A343: 'Airbus A340-300',
  A346: 'Airbus A340-600',
  A359: 'Airbus A350-900',
  A35K: 'Airbus A350-1000',
  A388: 'Airbus A380-800',
  A306: 'Airbus A300-600',
  A30B: 'Airbus A300',
  // Boeing
  B712: 'Boeing 717-200',
  B733: 'Boeing 737-300',
  B734: 'Boeing 737-400',
  B735: 'Boeing 737-500',
  B737: 'Boeing 737-700',
  B738: 'Boeing 737-800',
  B739: 'Boeing 737-900',
  B37M: 'Boeing 737 MAX 7',
  B38M: 'Boeing 737 MAX 8',
  B39M: 'Boeing 737 MAX 9',
  B3XM: 'Boeing 737 MAX 10',
  B744: 'Boeing 747-400',
  B748: 'Boeing 747-8',
  B752: 'Boeing 757-200',
  B753: 'Boeing 757-300',
  B762: 'Boeing 767-200',
  B763: 'Boeing 767-300',
  B764: 'Boeing 767-400',
  B772: 'Boeing 777-200',
  B77L: 'Boeing 777-200LR / 777F',
  B773: 'Boeing 777-300',
  B77W: 'Boeing 777-300ER',
  B788: 'Boeing 787-8 Dreamliner',
  B789: 'Boeing 787-9 Dreamliner',
  B78X: 'Boeing 787-10 Dreamliner',
  MD11: 'McDonnell Douglas MD-11',
  // Regional & Turboprop
  E170: 'Embraer E170',
  E75L: 'Embraer E175',
  E75S: 'Embraer E175',
  E190: 'Embraer E190',
  E195: 'Embraer E195',
  E290: 'Embraer E190-E2',
  E295: 'Embraer E195-E2',
  E145: 'Embraer ERJ-145',
  CRJ2: 'Bombardier CRJ-200',
  CRJ7: 'Bombardier CRJ-700',
  CRJ9: 'Bombardier CRJ-900',
  CRJX: 'Bombardier CRJ-1000',
  AT45: 'ATR 42-500',
  AT72: 'ATR 72',
  AT75: 'ATR 72-500',
  AT76: 'ATR 72-600',
  DH8D: 'De Havilland Dash 8-400',
  C919: 'COMAC C919',
  ARJ2: 'COMAC C909 (ARJ21)',
  // Business Jets & General Aviation
  GLF5: 'Gulfstream G550',
  GLF6: 'Gulfstream G650',
  GA6C: 'Gulfstream G600',
  GLEX: 'Bombardier Global Express',
  GL7T: 'Bombardier Global 7500',
  CL60: 'Bombardier Challenger 600',
  CL35: 'Bombardier Challenger 350',
  F900: 'Dassault Falcon 900',
  FA7X: 'Dassault Falcon 7X',
  FA8X: 'Dassault Falcon 8X',
  C56X: 'Cessna Citation Excel',
  C68A: 'Cessna Citation Latitude',
  C700: 'Cessna Citation Longitude',
  PC12: 'Pilatus PC-12',
  C172: 'Cessna 172 Skyhawk',
  C208: 'Cessna 208 Caravan',
};

const CALLSIGN_ICAO_PREFIX_RE = /^([A-Z]{3})(\d[A-Z0-9]*)$/;

/**
 * Extract the 3-letter ICAO airline code from a commercial flight callsign (e.g. "EVA198" -> "EVA").
 * Requires a digit immediately after the 3 letters to avoid false positives on registrations (e.g. "N12345") or "ICAO-899001".
 */
export function extractAirlineIcaoFromCallsign(callsign: string | undefined): string | null {
  if (!callsign) return null;
  const cleaned = callsign.trim().toUpperCase();
  const match = CALLSIGN_ICAO_PREFIX_RE.exec(cleaned);
  if (!match) return null;
  return match[1]!;
}

export function lookupAirlineByIcao(icao: string | undefined): AirlineReference | null {
  if (!icao) return null;
  const key = icao.trim().toUpperCase();
  return AIRLINE_BY_ICAO[key] ?? null;
}

export function lookupAirlineByCallsign(
  callsign: string | undefined,
): { ref: AirlineReference; flightNumber?: string } | null {
  if (!callsign) return null;
  const cleaned = callsign.trim().toUpperCase();
  const match = CALLSIGN_ICAO_PREFIX_RE.exec(cleaned);
  if (!match) return null;
  const ref = AIRLINE_BY_ICAO[match[1]!];
  if (!ref) return null;
  const flightNumber = ref.iata ? `${ref.iata}${match[2]!}` : undefined;
  return { ref, flightNumber };
}

export function lookupAircraftModelByIcao(icaoType: string | undefined): string | null {
  if (!icaoType) return null;
  const key = icaoType.trim().toUpperCase();
  return AIRCRAFT_MODEL_BY_ICAO[key] ?? null;
}

/**
 * Normalize manufacturer + type strings from ADSBDB / HexDB or ICAO type designator
 * into a clean readable model name (e.g. "Boeing 777-300ER" or "Boeing 777-35EER").
 */
export function formatAircraftModelDisplay(
  icaoType?: string,
  rawType?: string,
  manufacturer?: string,
): string | undefined {
  const cleanMfg = manufacturer?.trim() ?? '';
  const cleanType = rawType?.trim() ?? '';
  const cleanIcao = icaoType?.trim().toUpperCase() ?? '';

  // Prefer canonical readable model from ICAO code when rawType is empty or identical to ICAO
  const canonical = cleanIcao ? AIRCRAFT_MODEL_BY_ICAO[cleanIcao] : undefined;
  if (!cleanType || cleanType.toUpperCase() === cleanIcao) {
    return canonical ?? (cleanMfg && cleanIcao ? `${cleanMfg} ${cleanIcao}` : cleanIcao || undefined);
  }

  // Combine manufacturer + rawType cleanly without duplicating manufacturer prefix (e.g. "Boeing Boeing 777")
  const normalizedType = cleanType.replace(/\s+/g, ' ');
  if (cleanMfg) {
    const typeLower = normalizedType.toLowerCase();
    const mfgLower = cleanMfg.toLowerCase();
    if (typeLower.startsWith(mfgLower)) {
      return normalizedType;
    }
    // Convert "777 35EER" -> "777-35EER" for Boeing/Airbus readability
    const hyphenated = /^(7\d{2}|A3\d{2})\s+([A-Z0-9]+)$/i.test(normalizedType)
      ? normalizedType.replace(/\s+/, '-')
      : normalizedType;
    return `${cleanMfg} ${hyphenated}`;
  }

  return canonical ?? normalizedType;
}

export interface FlightScheduleEstimateInput {
  lat: number;
  lon: number;
  speedMs: number;
  altM?: number;
  onGround?: boolean;
  referenceTimeMs: number;
  origin?: FlightAirportInfo;
  destination?: FlightAirportInfo;
  existingSchedule?: FlightScheduleInfo;
}

function hasValidCoords(airport: FlightAirportInfo | undefined): airport is FlightAirportInfo & {
  lat: number;
  lon: number;
} {
  return (
    airport !== undefined &&
    typeof airport.lat === 'number' &&
    typeof airport.lon === 'number' &&
    Number.isFinite(airport.lat) &&
    Number.isFinite(airport.lon) &&
    airport.lat >= -90 &&
    airport.lat <= 90 &&
    airport.lon >= -180 &&
    airport.lon <= 180
  );
}

/**
 * Compute great-circle route progress, flown/remaining distances, and estimated
 * departure/arrival times (ETD/ETA/ETE) from live aircraft kinematics and airport
 * coordinates. When an official schedule ('airlabs') is already present, preserves
 * official schedule times/delays while enriching live distance & progress metrics.
 */
export function estimateFlightSchedule(
  input: FlightScheduleEstimateInput,
): FlightScheduleInfo | undefined {
  const { lat, lon, speedMs, altM, onGround, referenceTimeMs, origin, destination, existingSchedule } =
    input;
  const hasOfficial = existingSchedule?.source === 'airlabs';

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    !Number.isFinite(referenceTimeMs) ||
    !hasValidCoords(origin) ||
    !hasValidCoords(destination)
  ) {
    if (!hasOfficial || !existingSchedule) return undefined;
    const targetArrMs =
      existingSchedule.arrivalActualMs ??
      existingSchedule.arrivalEstimatedMs ??
      existingSchedule.arrivalScheduledMs;
    const remainingMinutes =
      existingSchedule.status === 'landed'
        ? 0
        : targetArrMs !== undefined && Number.isFinite(referenceTimeMs)
          ? Math.max(0, Math.round((targetArrMs - referenceTimeMs) / 60_000))
          : existingSchedule.remainingMinutes;
    return {
      ...existingSchedule,
      remainingMinutes,
    };
  }

  const totalDistanceKm = haversineKm(origin.lat, origin.lon, destination.lat, destination.lon);
  if (totalDistanceKm < 10) {
    return hasOfficial ? existingSchedule : undefined;
  }

  const distFromOriginKm = haversineKm(origin.lat, origin.lon, lat, lon);
  const distToDestKm = haversineKm(lat, lon, destination.lat, destination.lon);

  // Guard against stale/reverse static callsign routes where the aircraft is far off-corridor
  const maxPlausibleSum = Math.max(totalDistanceKm * 1.85, totalDistanceKm + 1500);
  const onRouteCorridor = distFromOriginKm + distToDestKm <= maxPlausibleSum;
  if (!onRouteCorridor) {
    if (!hasOfficial || !existingSchedule) return undefined;
    const targetArrMs =
      existingSchedule.arrivalActualMs ??
      existingSchedule.arrivalEstimatedMs ??
      existingSchedule.arrivalScheduledMs;
    const remainingMinutes =
      existingSchedule.status === 'landed'
        ? 0
        : targetArrMs !== undefined
          ? Math.max(0, Math.round((targetArrMs - referenceTimeMs) / 60_000))
          : existingSchedule.remainingMinutes;
    return {
      ...existingSchedule,
      totalDistanceKm: Math.round(totalDistanceKm),
      remainingMinutes,
    };
  }

  const denom = distFromOriginKm + distToDestKm;
  const rawProgress = denom > 0 ? distFromOriginKm / denom : 0;
  const progressRatio = Math.max(0, Math.min(1, Math.round(rawProgress * 1000) / 1000));
  const flownDistanceKm = Math.round(distFromOriginKm);
  const remainingDistanceKm = Math.round(distToDestKm);

  const isGround = Boolean(onGround) || (Number.isFinite(speedMs) && speedMs < 45 && (altM ?? 0) < 300);

  let estimatedRemainingMin: number | undefined;
  let estimatedDepMs: number | undefined;
  let estimatedArrMs: number | undefined;
  let inferredStatus: FlightScheduleInfo['status'] = 'en-route';

  if (isGround && progressRatio < 0.15) {
    inferredStatus = 'scheduled';
  } else if (isGround && progressRatio > 0.85) {
    inferredStatus = 'landed';
    estimatedRemainingMin = 0;
  } else {
    const rawGsKmH = Number.isFinite(speedMs) && speedMs >= 55 ? speedMs * 3.6 : 780;
    const gsKmH = Math.max(180, Math.min(1150, rawGsKmH));
    // Account for descent/approach deceleration when still at cruise altitude
    const approachBufferMin =
      remainingDistanceKm > 80 && (altM ?? 5000) > 3000
        ? 12
        : remainingDistanceKm > 25
          ? 5
          : 0;
    estimatedRemainingMin = Math.max(1, Math.round((distToDestKm / gsKmH) * 60 + approachBufferMin));
    estimatedArrMs = referenceTimeMs + estimatedRemainingMin * 60_000;

    // Back-calculate estimated takeoff with climb-out speed adjustment
    const avgFlownKmH = Math.max(360, Math.min(920, gsKmH * 0.92));
    const climbBufferMin = flownDistanceKm > 80 ? 10 : flownDistanceKm > 20 ? 4 : 1;
    const elapsedMin = Math.max(1, Math.round((distFromOriginKm / avgFlownKmH) * 60 + climbBufferMin));
    estimatedDepMs = referenceTimeMs - elapsedMin * 60_000;
  }

  if (hasOfficial && existingSchedule) {
    const officialArrMs =
      existingSchedule.arrivalActualMs ??
      existingSchedule.arrivalEstimatedMs ??
      existingSchedule.arrivalScheduledMs;
    const officialRemainingMin =
      existingSchedule.status === 'landed'
        ? 0
        : officialArrMs !== undefined
          ? Math.max(0, Math.round((officialArrMs - referenceTimeMs) / 60_000))
          : estimatedRemainingMin;

    return {
      ...existingSchedule,
      status: existingSchedule.status ?? inferredStatus,
      totalDistanceKm: Math.round(totalDistanceKm),
      flownDistanceKm,
      remainingDistanceKm,
      progressRatio: existingSchedule.status === 'landed' ? 1 : progressRatio,
      remainingMinutes: officialRemainingMin,
    };
  }

  return {
    source: 'estimated',
    status: inferredStatus,
    departureEstimatedMs: estimatedDepMs,
    arrivalEstimatedMs: estimatedArrMs,
    totalDistanceKm: Math.round(totalDistanceKm),
    flownDistanceKm,
    remainingDistanceKm,
    progressRatio: inferredStatus === 'landed' ? 1 : inferredStatus === 'scheduled' ? 0 : progressRatio,
    remainingMinutes: estimatedRemainingMin,
  };
}
