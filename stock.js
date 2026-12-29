
const express = require("express");
const { llamarKame } = require("./kameClient");

const router = express.Router();

// Cache simple en memoria para no gastar cuota de KAME en cada carga
// de pantalla. Se refresca sola cada X minutos (ver server.js).
let cacheStockGeneral = { datos: null, actualizadoEn: null };

router.get("/", async (req, res) => {
  try {
    if (!cacheStockGeneral.datos) {
      cacheStockGeneral.datos = await llamarKame("/Inventario/getStock");
      cacheStockGeneral.actualizadoEn = new Date().toISOString();
    }
    res.json({
      actualizadoEn: cacheStockGeneral.actualizadoEn,
      datos: cacheStockGeneral.datos,
    });
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

router.get("/bodega/:nombreBodega", async (req, res) => {
  try {
    const datos = await llamarKame(
      `/Inventario/getStockBodega/${encodeURIComponent(req.params.nombreBodega)}`
    );
    res.json(datos);
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

router.get("/articulo/:nombreArticulo", async (req, res) => {
  try {
    const datos = await llamarKame(
      `/Inventario/getStockArticulo/${encodeURIComponent(req.params.nombreArticulo)}`
    );
    res.json(datos);
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

router.get("/articulo/:nombreArticulo/bodega/:nombreBodega", async (req, res) => {
  try {
    const { nombreArticulo, nombreBodega } = req.params;
    const datos = await stockEnBodega(nombreArticulo, nombreBodega);
    res.json(datos);
  } catch (error) {
    res.status(500).json({ error: error.message, detalle: error.detalle });
  }
});

// Stock de un artículo en una bodega. KAME recibe el NOMBRE dentro de la URL y
// no reconoce los que llevan "/" (ej. "TUBO-BRUNIDO-4X4-5/8pulgR"): responde que
// no existen. Para esos se lee la bodega completa y se busca ahí el artículo.
const cacheBodega = new Map(); // bodega -> { filas, en }
async function stockEnBodega(articulo, bodega) {
  if (!String(articulo).includes("/")) {
    return llamarKame(
      `/Inventario/getStockArticuloByBodega/${encodeURIComponent(articulo)}/${encodeURIComponent(bodega)}`
    );
  }
  let c = cacheBodega.get(bodega);
  if (!c || Date.now() - c.en > 60 * 1000) {
    const r = await llamarKame(`/Inventario/getStockBodega/${encodeURIComponent(bodega)}`);
    const filas = Array.isArray(r) ? r : r?.items ?? r?.data;
    if (!Array.isArray(filas)) throw new Error(`KAME no entregó el stock de ${bodega}`);
    c = { filas, en: Date.now() };
    cacheBodega.set(bodega, c);
  }
  const norm = (s) => String(s ?? "").trim().toLowerCase();
  const fila = c.filas.find((f) => norm(f.articulo) === norm(articulo));
  if (!fila) throw new Error(`No se encontró ${articulo} en la bodega ${bodega}`);
  return { articulo: fila.articulo, SKU: fila.SKU, bodega, saldo: Number(fila.saldo ?? 0) };
}

// Se llama desde server.js cada cierto tiempo para refrescar la cache
async function refrescarCacheStock() {
  try {
    cacheStockGeneral.datos = await llamarKame("/Inventario/getStock");
    cacheStockGeneral.actualizadoEn = new Date().toISOString();
    console.log("Cache de stock actualizada:", cacheStockGeneral.actualizadoEn);
  } catch (error) {
    console.error("Error refrescando cache de stock:", error.message);
  }
}

module.exports = { router, refrescarCacheStock, stockEnBodega };
