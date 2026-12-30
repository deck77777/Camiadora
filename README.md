# NordicTrack Series 5 — Control Web Bluetooth (`I_TL`)

Aplicación web **mobile-first** (PWA instalable en tu teléfono) para controlar tu caminadora **NordicTrack Series 5** por Bluetooth sin pagar iFit, y guardar sesiones y rutinas en **Supabase**.

## 1. Datos detectados de tu caminadora (nRF Connect)
- **Nombre BLE:** `I_TL`
- **Fabricante:** `Icon Health and Fitness <0x01A5>`
- **Servicio principal iFit:** `00001533-1412-efde-1523-785feabcd123`
  - **TX (Write):** `00001534-1412-efde-1523-785feabcd123`
  - **RX (Notify):** `00001535-1412-efde-1523-785feabcd123`
- **Servicio auxiliar:** `00001400-555e-e99c-e511-f9f4f8daeb24`
- **DFU:** `00001530-1212-efde-1523-785feabcd123`

## 2. Configura tu base de datos en Supabase (1 sola vez)
1. Abre tu proyecto en Supabase.
2. Ve a **SQL Editor** → **New query**.
3. Copia y pega todo el contenido de [`supabase/schema.sql`](./supabase/schema.sql) y presiona **Run**.
4. Esto crea 3 tablas con políticas RLS listas para la clave pública `sb_publishable_...`:
   - `workouts` (historial de sesiones y gráficas)
   - `presets` (rutinas por intervalos + 3 rutinas de ejemplo)
   - `ble_logs` (diagnóstico de servicios/paquetes BLE)

> **Nota de seguridad:** la app ya viene configurada en `js/config.js` usando únicamente tu clave pública `sb_publishable_...` (y **sin** enviarla como `Authorization: Bearer`, siguiendo el estándar actual de Supabase). Nunca agregues una clave `sb_secret_...` o `service_role` al frontend.

## 3. Cómo abrirla en tu teléfono (IMPORTANTE: requiere HTTPS)
Web Bluetooth **solo funciona sobre HTTPS o `localhost`**, no abriendo `index.html` como archivo local.
- **Opción más rápida (sin instalar nada):** sube esta carpeta a **Netlify Drop** (`https://app.netlify.com/drop`), **Cloudflare Pages**, **Vercel** o **GitHub Pages**.
- **En Android:** abre la URL HTTPS en **Chrome** o **Edge** y (opcional) usa *"Agregar a pantalla principal"* para instalarla como app.
- **En iPhone:** Safari no soporta Web Bluetooth; usa el navegador **Bluefy** desde el App Store.

## 4. Primer uso frente a la caminadora
1. Enciende la caminadora (asegúrate de tener puesta la **llave de seguridad** y de que **nRF Connect no esté conectado** al mismo tiempo).
2. Abre la web → **Conectar Bluetooth** → elige **`I_TL`**.
3. Prueba los botones de **Iniciar / Velocidad / Inclinación / Detener**.
4. **Si tu firmware Series 5 no responde al primer intento:**
   - Ve a la pestaña **BLE** (Inspector).
   - Verás automáticamente las características reales dentro de `00001533-...`.
   - Prueba **Enviar Init I_TL**, activar **Polling 250ms**, o cambiar el perfil entre `escala ×100` y `escala ×10`.
   - Toca **Copiar** (o **Subir a Supabase**) en el registro BLE y mándame ese texto para ajustar los bytes exactos de tu firmware.

## 5. Estructura del proyecto
```text
nordictrack-series5-web/
├── index.html          # Interfaz móvil (Control, Rutinas, Historial, BLE)
├── styles.css          # Estilos oscuros de alto contraste
├── manifest.json       # Configuración PWA instalable
├── sw.js               # Service Worker offline básico
├── js/
│   ├── config.js       # UUIDs de I_TL y configuración de Supabase
│   ├── protocol.js     # Tramas FitPro/iFit (FE 02) + respaldo FTMS + calorías ACSM
│   ├── ble.js          # Motor Web Bluetooth + auto-descubrimiento + Modo Demo
│   ├── supabase.js     # Cliente REST compatible con claves sb_publishable_...
│   └── app.js          # Lógica de UI, cronómetro, rutinas y gráficas
└── supabase/
    └── schema.sql      # Tablas, políticas RLS y rutinas de ejemplo
```
