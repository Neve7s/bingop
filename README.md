# BingoFriends 🎱

Bingo en vivo entre amigos. Crea una sala, comparte el link y jueguen desde cualquier dispositivo. **Sin registro**: tu nombre, tus salas y tus preferencias viven en tu `localStorage`.

## Cómo funciona

- **Salas por link** – el anfitrión crea la sala y comparte `https://tu-dominio/?sala=ABCDE`.
- **Tiempo real sin servidor propio** – el navegador del anfitrión es la autoridad del juego y los invitados se conectan directo por WebRTC usando [PeerJS](https://peerjs.com/) (broker público gratuito). El sitio completo es estático.
- **Cartillas configurables** – el anfitrión elige cuántas cartillas tiene cada jugador (1 a 4) y el ritmo del sorteo (2, 3 o 5 segundos).
- **Sorteo animado** – bolillas saliendo de la urna, historial de salidas y tablero completo del 1 al 90.
- **Gana el primero** que complete una cartilla (sus 10 números sorteados).
- **Persistencia** – si el anfitrión recarga la página, la sala (código, jugadores, cartillas y sorteo) se reanuda desde `localStorage`; los invitados se reconectan solos.

> El anfitrión debe mantener la pestaña de la sala abierta mientras se juega: su navegador es el servidor del juego.

## Desarrollo local

Los módulos ES necesitan un servidor HTTP (no abras `index.html` con doble clic):

```bash
npm start            # sirve el proyecto en http://localhost:4173
# o
python -m http.server 4173
```

Para probar con dos jugadores abre la sala en dos navegadores (o una ventana normal y una de incógnito): cada pestaña cuenta como un jugador distinto.

## Tests

```bash
npm test             # node --test (Node 18+)
```

## Deploy en Render (sitio estático)

1. Sube el repo a GitHub.
2. En Render: **New → Static Site** y conecta el repo.
3. Configuración:
   - **Build Command**: vacío (no hay build)
   - **Publish Directory**: `.`
4. Deploy. Render te da una URL `https://bingofriends.onrender.com`.
5. (Alternativa) El archivo `render.yaml` describe el mismo servicio para desplegar con **Blueprints**.

## Subdominio `bing.hieyson`

En Render: **tu servicio → Settings → Custom Domains → Add Custom Domain** y escribe `bing.hieyson` (o `bing.hieyson.com` si tu dominio base es `hieyson.com`). Render te mostrará el registro DNS exacto a crear; normalmente en tu proveedor de DNS:

| Tipo | Nombre | Valor |
|------|--------|-------|
| CNAME | `bing` | `bingofriends.onrender.com` |

Render emite el certificado TLS automáticamente cuando el DNS propaga.

## Estructura

```
index.html          # SPA: home, lobby y partida
css/styles.css      # tema completo, responsive y reduced-motion
js/game.js          # lógica pura del bingo (testeada)
js/net.js           # PeerJS: host autoritativo + invitados
js/storage.js       # localStorage (nombre, salas, preferencias)
js/app.js           # controlador y UI
tests/game.test.js  # tests de la lógica
render.yaml         # blueprint de Render
```

## Datos guardados

Clave `bingofriends:v1` en `localStorage`: nombre, id del dispositivo, sonido, ajustes usados, historial de salas y la sala activa del anfitrión. Nada se envía a un servidor; lo que viaja entre jugadores va por la conexión P2P.
