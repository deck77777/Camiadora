// Configuración principal de la app.
// Nota: La clave "sb_publishable_..." es pública para frontend (junto con RLS en Supabase).
// Nunca pongas aquí una clave secret / service_role.

export const APP_CONFIG = {
  supabase: {
    url: 'https://jjhlzawiyaavjrvpceww.supabase.co',
    restUrl: 'https://jjhlzawiyaavjrvpceww.supabase.co/rest/v1',
    publishableKey: 'sb_publishable_jX_Wu_O0U18QbZIezfjgAg_wTCVsKRt',
  },
  treadmill: {
    defaultName: 'I_TL',
    knownAddress: 'F4:E2:72:C7:CC:EB',
    companyId: 0x01a5, // Icon Health and Fitness
    services: {
      ifitPrimary: '00001533-1412-efde-1523-785feabcd123',
      dfu: '00001530-1212-efde-1523-785feabcd123',
      customAux: '00001400-555e-e99c-e511-f9f4f8daeb24',
      ftms: 0x1826,
      deviceInfo: 0x180a,
    },
    characteristics: {
      ifitWrite: '00001534-1412-efde-1523-785feabcd123',
      ifitNotify: '00001535-1412-efde-1523-785feabcd123',
      ftmsControlPoint: 0x2ad9,
      ftmsTreadmillData: 0x2acd,
      ftmsStatus: 0x2ada,
    },
    limits: {
      minSpeedKmh: 0.8,
      maxSpeedKmh: 16.0,
      speedStepKmh: 0.1,
      minIncline: 0.0,
      maxIncline: 12.0,
      inclineStep: 0.5,
    },
    pollIntervalMs: 250,
  },
  defaults: {
    unit: 'kmh', // 'kmh' | 'mph'
    userWeightKg: 75,
  },
};
