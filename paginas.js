const { llamarKame } = require("./kameClient");

const filasDe = (r) => (Array.isArray(r) ? r : r?.items ?? r?.data ?? []);

// Trae TODAS las páginas de un listado de KAME. Se guía por el "total" que
// informa KAME, así no se corta aunque entregue menos filas por página que las
// pedidas. Si no viene "total", termina con la primera página incompleta.
async function traerTodas(ruta, { porPagina = 500, maxPaginas = 200 } = {}) {
  const todas = [];
  let anterior = null;
  for (let pagina = 1; ; pagina++) {
    if (pagina > maxPaginas) throw new Error(`Listado demasiado largo en ${ruta}`);
    const r = await llamarKame(`${ruta}${ruta.includes("?") ? "&" : "?"}page=${pagina}&per_page=${porPagina}`);
    if (r?.Estado === "Error") {
      const e = new Error("KAME respondió con error");
      e.detalle = r;
      throw e;
    }
    const filas = filasDe(r);
    if (!filas.length) break;
    // Si KAME ignora la paginación y repite la misma página, cortamos
    const huella = JSON.stringify(filas);
    if (huella === anterior) break;
    anterior = huella;
    todas.push(...filas);
    const total = r?.total != null ? Number(r.total) : NaN;
    if (Number.isFinite(total) ? todas.length >= total : filas.length < porPagina) break;
  }
  return todas;
}

module.exports = { traerTodas, filasDe };
