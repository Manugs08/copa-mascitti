# Copa Navideña del Sabor 2026 · Navidad Familia Mascitti

App para el torneo gastronómico familiar. Cada uno entra desde su celular:

- **Inscribir plato**: nombre, descripción, foto opcional y quién lo cocinó (individual o en pareja). Recibe un número para poner junto a la fuente. Nadie ve quién cocinó qué hasta la premiación.
- **Votar**: cada persona elige su jurado (15 o más / 14 o menos) y sus 3 favoritos (5, 3 y 1 punto). No se puede votar el plato propio ni votar dos veces.
- **Anfitrión**: abre y cierra cada etapa, ve la tabla de puntos, desempata y revela los premios. Al revelar, aparecen en todos los celulares a la vez.

Puntaje: cada jurado reparte el 100 % de sus puntos y los dos pesan 50 %, sin importar cuántos voten.

## Cómo ponerla en internet (Vercel + Upstash, gratis)

1. **GitHub**: creá un repositorio nuevo (por ejemplo `copa-mascitti`). Elegí *Add file → Upload files* y arrastrá todo el contenido de esta carpeta (`api`, `lib`, `public`, `package.json`, `README.md`). Después tocá *Commit changes*.
2. **Vercel**: entrá a vercel.com con tu cuenta de GitHub, tocá *Add New → Project*, elegí el repositorio y tocá *Deploy*. No hace falta cambiar ninguna opción.
3. **Base de datos**: en el proyecto de Vercel, andá a la pestaña *Storage → Create Database* y elegí **Upstash for Redis** (plan gratis). Conectala al proyecto. Vercel agrega solo las variables de conexión.
4. **Volver a publicar**: en *Deployments*, abrí el menú `…` del último deploy y tocá *Redeploy*, para que la app tome la base de datos.
5. Abrí el link (por ejemplo `copa-mascitti.vercel.app`), entrá a **Anfitrión** y elegí tu clave. La primera clave que escribas queda guardada.
   - Opcional: también podés fijar la clave en Vercel, en *Settings → Environment Variables*, con el nombre `ADMIN_PIN`.
6. Compartí el link por WhatsApp. Para que sea más fácil, podés armar un código QR del link y dejarlo impreso en la mesa.

## La noche de la Copa

1. **Inscripción**: todos cargan sus platos y escriben el número en un cartelito.
2. **Anfitrión → 2 · Votación**: todos votan desde su celular. En un mismo celular pueden votar varias personas, con el botón "Votar con otra persona en este celular".
3. **Anfitrión → 3 · Cerrar y premiar**: revelá Juvenil, Adultos y por último el Gran Campeón. Si hay empate, tocá "Desempatar" y todos vuelven a votar entre los finalistas.
4. Al terminar, "Copiar respaldo" guarda todos los datos como texto, y "Empezar de cero" deja la app lista para el año que viene.

## Estructura

- `public/index.html`: la app (una sola página).
- `api/copa.js`: la función de Vercel que conecta con Redis.
- `lib/copa.js`: las reglas, la validación de votos y los puntajes.
