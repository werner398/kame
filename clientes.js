  const express = require("express");
const { llamarKame } = require("./kameClient");
const db = require("./db");
const { traerTodas } = require("./paginas");

const router = express.Router();

// Lista de clientes (rut + nombre) para el buscador. KAME no tiene un
// endpoint de búsqueda por nombre, así que juntamos tres fuentes y
// filtramos localmente:
//   1. Fichas de clientes (getListFicha paginado, sin rut) — la más completa,
//      si KAME la entrega así.
//   2. Ventas de los últimos 6 meses (getInformeVentas, bloques de 31 días).
//   3. Cuentas por cobrar de los últimos 2 años (getCuentaxCobrar).
// Una fuente que falle no bloquea a las demás. Cache de 10 minutos.
//
// OJO: en KAME el "Código Cliente" es el mismo RUT, así que la búsqueda
// cubre nombre, código y RUT a la vez.
let cacheClientes = { lista: null, actualizadoEn: null, fuentes: null };

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

const clientesDesdeFichas = () => traerTodas("/Maestro/getListFicha");

async function clientesDesdeVentas() {
  const filas = [];
  const hoy = Date.now();
  for (let i = 0; i < 6; i++) {
    const hasta = iso(hoy - i * 31 * 86400000);
    const desde = iso(hoy - (i + 1) * 31 * 86400000 + 86400000);
    filas.push(...(await traerTodas(`/Documento/getInformeVentas?fechaDesde=${desde}&fechaHasta=${hasta}`)));
  }
  return filas;
}

const clientesDesdeCobranza = () => cuentasPorCobrar();

async function obtenerListaClientes() {
  const ahora = Date.now();
  if (cacheClientes.lista && ahora - cacheClientes.actualizadoEn < 10 * 60 * 1000) {
    return cacheClientes.lista;
  }

  const vistos = new Map();
  const fuentes = {};
  for (const [nombre, fn] of [
    ["fichas", clientesDesdeFichas],
    ["ventas", clientesDesdeVentas],
    ["cobranza", clientesDesdeCobranza],
  ]) {
    try {
      const filas = await fn();
      let n = 0;
      for (const f of filas) {
        const rut = f.Rut ?? f.rut;
        const razon = f.RznSocial ?? f.RazonSocial ?? f.Nombre ?? f.rznSocial;
        const k = normRut(rut);
        if (k && razon && !vistos.has(k)) { vistos.set(k, { rut, nombre: String(razon) }); n++; }
      }
      fuentes[nombre] = { filas: filas.length, clientesNuevos: n };
    } catch (error) {
      fuentes[nombre] = { error: error.message };
    }
  }

  // Si KAME no entregó las fichas, no reemplazamos un listado bueno por uno
  // incompleto, y volvemos a intentar en 30 segundos en vez de 10 minutos.
  const incompleto = Boolean(fuentes.fichas.error);
  if (!incompleto || !cacheClientes.lista?.length) cacheClientes.lista = [...vistos.values()];
  cacheClientes.actualizadoEn = incompleto ? ahora - 9.5 * 60 * 1000 : ahora;
  cacheClientes.fuentes = fuentes;
  return cacheClientes.lista;
}

// La ficha de KAME trae la razón social en "RazonSocial" y la dirección y los
// contactos dentro de listas (Direcciones[], Contactos[]). Esto la deja en un
// formato plano, tomando la primera dirección y el primer contacto.
function normalizarFicha(f) {
  if (!f) return null;
  const dir = (Array.isArray(f.Direcciones) && f.Direcciones[0]) || {};
  const con = (Array.isArray(f.Contactos) && f.Contactos[0]) || {};
  const primero = (...v) => v.find((x) => x != null && String(x).trim() !== "") ?? "";
  return {
    Rut: f.Rut ?? f.rut ?? "",
    RznSocial: primero(f.RznSocial, f.RazonSocial, f.Nombre),
    Giro: primero(f.Giro, f.Actividad, f.GiroComercial, dir.Giro),
    Direccion: primero(f.Direccion, dir.Direccion, dir.Calle, dir.DireccionCompleta),
    Comuna: primero(f.Comuna, dir.Comuna),
    Ciudad: primero(f.Ciudad, dir.Ciudad, dir.Region),
    Telefono: primero(f.Telefono, con.Telefono, con.Celular, dir.Telefono),
    Email: primero(f.Email, con.Email, con.Correo, dir.Email),
    Contacto: primero(f.Contacto, con.Nombre, con.NombreContacto),
    CondicionVenta: primero(f.CondicionVenta, f.CondicionPago, f.FormaPago),
  };
}

// ---------- Saldo pendiente de un cliente ----------
// Recorre TODAS las páginas de cuentas por cobrar (getCuentaxCobrar) y filtra
// por RUT. Se cachea 5 minutos para no gastar cuota de KAME en cada consulta.
let cacheCxC = { filas: null, en: 0 };
const normRut = (r) => String(r || "").replace(/\./g, "").trim().toUpperCase();

async function cuentasPorCobrar() {
  if (cacheCxC.filas && Date.now() - cacheCxC.en < 5 * 60 * 1000) return cacheCxC.filas;
  const ahora = Date.now();
  const desde = iso(ahora - 3650 * 86400000), hasta = iso(ahora + 1095 * 86400000);
  const todas = await traerTodas(
    `/Contabilidad/getCuentaxCobrar?fechaVencimientoDesde=${desde}&fechaVencimientoHasta=${hasta}`
  );
  cacheCxC = { filas: todas, en: Date.now() };
  return todas;
}

// GET /api/clientes/:rut/saldo — documentos pendientes de pago, total, vencido y por vencer
router.get("/:rut/saldo", async (req, res) => {
  try {
    if (req.query.refrescar === "1") cacheCxC.en = 0;
    const rut = normRut(req.params.rut);
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
    const documentos = (await cuentasPorCobrar())
      .filter((d) => normRut(d.Rut ?? d.rutCliente ?? d.rut) === rut)
      .map((d) => {
        const vence = String(d.FechaVencimiento ?? d.fechaVencimiento ?? "").slice(0, 10);
        const saldo = Number(d.Saldo ?? d.saldo ?? 0);
        const diasVencido = vence && vence < hoy ? Math.round((new Date(hoy) - new Date(vence)) / 86400000) : 0;
        return {
          documento: d.Documento ?? d.tipoDocumento ?? "",
          folio: d.FolioDocumento ?? d.numero ?? "",
          emision: String(d.Fecha ?? d.fechaEmision ?? "").slice(0, 10),
          vencimiento: vence,
          total: Number(d.Total ?? d.total ?? 0),
          saldo,
          diasVencido,
        };
      })
      .filter((d) => d.saldo !== 0)
      .sort((a, b) => String(a.vencimiento).localeCompare(String(b.vencimiento)));
    const suma = (lista) => lista.reduce((a, d) => a + d.saldo, 0);
    const vencidos = documentos.filter((d) => d.diasVencido > 0);
    res.json({
      rut: req.params.rut,
      documentos,
      saldoTotal: suma(documentos),
      saldoVencido: suma(vencidos),
      documentosVencidos: vencidos.length,
      saldoPorVencer: suma(documentos) - suma(vencidos),
      actualizadoEn: new Date(cacheCxC.en).toISOString(),
    });
  } catch (error) {
    res.status(502).json({ error: error.message, detalle: error.detalle });
  }
});

// GET /api/clientes/fuentes — diagnóstico: cuántos clientes aporta cada fuente
router.get("/fuentes", async (req, res) => {
  if (req.query.refrescar === "1") cacheClientes.actualizadoEn = 0;
  try {
    const lista = await obtenerListaClientes();
    res.json({ total: lista.length, fuentes: cacheClientes.fuentes, actualizadoEn: new Date(cacheClientes.actualizadoEn).toISOString() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/clientes/buscar?nombre=angelica  (o un RUT/código parcial, ej: 10264643)
// OJO: esta ruta va ANTES de "/:rut" para que Express no la confunda
// con una búsqueda de ficha por RUT.
router.get("/buscar", async (req, res) => {
  try {
    const q = (req.query.nombre || "").trim().toLowerCase();
    if (q.length < 2) {
      return res.status(400).json({ error: "Escribe al menos 2 letras o números para buscar" });
    }
    const lista = await obtenerListaClientes();
    const coincidencias = lista
      .filter(
        (c) =>
          c.nombre.toLowerCase().includes(q) ||
          c.rut.toLowerCase().replace(/\./g, "").includes(q.replace(/\./g, ""))
      )
      .slice(0, 20);
    res.json({ coincidencias });
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

// Ficha del cliente (nombre, dirección, teléfono, contacto, email)
// más sus comentarios propios, todo en una sola respuesta para el dashboard.
router.get("/:rut", async (req, res) => {
  try {
    const ficha = await llamarKame(
      `/Maestro/getListFicha?rut=${encodeURIComponent(req.params.rut)}`
    );

    const comentarios = db
      .prepare(
        "SELECT id, usuario, comentario, fecha FROM comentarios_cliente WHERE rut_cliente = ? ORDER BY fecha DESC"
      )
      .all(req.params.rut);

    const filas = Array.isArray(ficha) ? ficha : ficha?.items ?? ficha?.data ?? (ficha ? [ficha] : []);
    res.json({ ficha, fichaNormalizada: normalizarFicha(filas[0]), comentarios });
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

router.post("/:rut/comentarios", (req, res) => {
  const { usuario, comentario } = req.body;

  if (!usuario || !comentario) {
    return res.status(400).json({ error: "Faltan usuario o comentario" });
  }

  const resultado = db
    .prepare(
      "INSERT INTO comentarios_cliente (rut_cliente, usuario, comentario) VALUES (?, ?, ?)"
    )
    .run(req.params.rut, usuario, comentario);

  res.json({ ok: true, id: resultado.lastInsertRowid });
});

module.exports = { router, normalizarFicha };
