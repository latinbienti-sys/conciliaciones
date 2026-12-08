/**
 * Normalizacion y cruce. Archivo compartido: lo usan el navegador (vista previa de la carga),
 * el Worker (validacion y conciliacion automatica) y las pruebas. Sin dependencias.
 */

// Bancos conocidos. "clave" es lo que se compara al cruzar; "palabras" sirve para reconocer el
// banco escrito a mano en el libro ("BBVA Provincial", "provincial", "PROV." -> provincial).
export const BANCOS = [
  { clave: 'provincial', nombre: 'Provincial', moneda: 'Bs', palabras: ['provincial', 'bbva', 'prov'] },
  { clave: 'banesco', nombre: 'Banesco', moneda: 'Bs', palabras: ['banesco'] },
  { clave: 'mercantil', nombre: 'Mercantil', moneda: 'Bs', palabras: ['mercantil'] },
  { clave: 'venezuela', nombre: 'Banco de Venezuela', moneda: 'Bs', palabras: ['venezuela', 'bdv'] },
  { clave: 'bancamiga', nombre: 'Bancamiga', moneda: 'Bs', palabras: ['bancamiga', 'banca amiga'] },
  { clave: 'zelle', nombre: 'Zelle', moneda: 'US$', palabras: ['zelle'] },
  { clave: 'binance', nombre: 'Binance', moneda: 'US$', palabras: ['binance', 'usdt'] },
  { clave: 'paypal', nombre: 'PayPal', moneda: 'US$', palabras: ['paypal'] },
];

const sinAcentos = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Clave del banco: una de BANCOS o, si no se reconoce, el texto limpio. '' si viene vacio. */
export function bancoClave(texto) {
  const t = limpiarTextoBanco(texto);
  if (!t) return '';
  for (const b of BANCOS) if (b.clave === t || b.palabras.some(p => p && (t.split(' ').includes(p) || t.includes(p) && p.length > 4))) return b.clave;
  return t;
}
const limpiarTextoBanco = texto => sinAcentos(texto).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Reemplaza la lista de bancos por la guardada en la base (pestaña Bancos). Se modifica la misma
 * lista para que todo lo que la importo vea los cambios. Las palabras se guardan limpias.
 */
export function fijarBancos(lista) {
  if (!Array.isArray(lista) || !lista.length) return;
  BANCOS.splice(0, BANCOS.length, ...lista.map(b => ({
    clave: b.clave, nombre: b.nombre, moneda: b.moneda || '', activo: b.activo !== 0 && b.activo !== false,
    palabras: [...new Set((Array.isArray(b.palabras) ? b.palabras : String(b.palabras || '').split(','))
      .map(limpiarTextoBanco).filter(Boolean))],
  })));
}

/** Clave para un banco nuevo a partir del nombre: "Banco Nacional de Credito" -> "nacionaldecredito". */
export const claveDeNombre = nombre => limpiarTextoBanco(nombre).replace(/^banco (de |del )?/, '').replace(/ /g, '').slice(0, 30);

export const bancoNombre = clave => (BANCOS.find(b => b.clave === clave) || {}).nombre || clave;
export const bancoMoneda = clave => (BANCOS.find(b => b.clave === clave) || {}).moneda || '';

/** Referencia: solo digitos, sin ceros a la izquierda. Si no tiene digitos, el texto en mayusculas. */
export function refNorm(ref) {
  const s = String(ref ?? '').trim();
  const dig = s.replace(/\D/g, '').replace(/^0+/, '');
  if (dig) return dig;
  return sinAcentos(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Las referencias coinciden si son iguales o si una termina en la otra y la corta tiene 4+ caracteres
 * (los bancos suelen recortar la referencia a los ultimos 4-8 digitos).
 */
export function refCoincide(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [c, l] = a.length <= b.length ? [a, b] : [b, a];
  return c.length >= 4 && l.endsWith(c);
}

/**
 * Monto en formato venezolano o internacional: "1.234,56", "1,234.56", "-1234.5", "Bs. 1.234,00",
 * "(150,00)" negativo. Numeros de Excel pasan tal cual. Devuelve null si no es un numero.
 */
export function leerMonto(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  let s = String(v ?? '').trim();
  if (!s) return null;
  let neg = /^\(.*\)$/.test(s) || /-/.test(s);
  s = s.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const pc = s.lastIndexOf(','), pp = s.lastIndexOf('.');
  if (pc >= 0 && pp >= 0) {
    s = pc > pp ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (pc >= 0) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) && s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (pp >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // "1.234" o "1.234.567" = miles
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round((neg ? -n : n) * 100) / 100;
}

/** Fecha a AAAA-MM-DD. Acepta dd/mm/aaaa, dd-mm-aa, aaaa-mm-dd, serial de Excel y Date. null si no sirve. */
export function leerFecha(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400e3).toISOString().slice(0, 10);
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  let a, me, d;
  if (m) [a, me, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) {
    [d, me, a] = [+m[1], +m[2], +m[3]];
    if (a < 100) a += 2000;
  } else return null;
  const f = new Date(Date.UTC(a, me - 1, d));
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== me - 1 || f.getUTCDate() !== d) return null;
  return f.toISOString().slice(0, 10);
}

const dias = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400e3;
const mismoMonto = (a, b) => Math.abs(a - b) < 0.005;
const bancoCompatible = (a, b) => !a || !b || a === b;

/**
 * Conciliacion automatica entre partidas pendientes del libro y del banco.
 * Cada partida: { id, fecha:'AAAA-MM-DD', ref (normalizada), monto (con signo), banco (clave) }.
 *
 * Paso 1 "referencia": misma referencia (o terminacion) + mismo monto + mismo banco, a 31 dias o menos.
 *         Si hay varias, la de fecha mas cercana.
 * Paso 2 "monto_fecha": mismo monto + mismo banco a `diasMonto` dias o menos, y SOLO si el par es
 *         unico de los dos lados (si hay dos depositos iguales no se adivina: queda para revision).
 * Devuelve [{ libro, banco, metodo }].
 */
export function conciliar(libro, banco, { diasMonto = 3, diasRef = 31 } = {}) {
  const pares = [];
  const usadosB = new Set(), usadosL = new Set();

  for (const l of libro) {
    if (!l.ref) continue;
    let mejor = null;
    for (const b of banco) {
      if (usadosB.has(b.id) || !mismoMonto(l.monto, b.monto) || !bancoCompatible(l.banco, b.banco)) continue;
      if (!refCoincide(l.ref, b.ref) || dias(l.fecha, b.fecha) > diasRef) continue;
      if (!mejor || dias(l.fecha, b.fecha) < dias(l.fecha, mejor.fecha)) mejor = b;
    }
    if (mejor) { pares.push({ libro: l.id, banco: mejor.id, metodo: 'referencia' }); usadosB.add(mejor.id); usadosL.add(l.id); }
  }

  const libreL = libro.filter(l => !usadosL.has(l.id));
  const libreB = banco.filter(b => !usadosB.has(b.id));
  const cand = (x, lista) => lista.filter(y => mismoMonto(x.monto, y.monto) && bancoCompatible(x.banco, y.banco) && dias(x.fecha, y.fecha) <= diasMonto);
  for (const l of libreL) {
    const cb = cand(l, libreB).filter(b => !usadosB.has(b.id));
    if (cb.length !== 1) continue;
    const cl = cand(cb[0], libreL).filter(x => !usadosL.has(x.id));
    if (cl.length !== 1) continue;
    pares.push({ libro: l.id, banco: cb[0].id, metodo: 'monto_fecha' });
    usadosB.add(cb[0].id); usadosL.add(l.id);
  }
  return pares;
}

// ------------------------------------------------------------ lectura de archivos (columnas)

/** Sugerencia de columna segun el encabezado. */
const PISTAS = {
  fecha: ['fecha', 'date', 'f. valor', 'fecha valor', 'fecha operacion', 'dia'],
  referencia: ['referencia', 'ref', 'nro', 'numero', 'n de ref', 'documento', 'transaction id', 'id de transaccion', 'confirmacion', 'comprobante'],
  monto: ['monto', 'importe', 'amount', 'total', 'neto', 'net'],
  credito: ['credito', 'abono', 'haber', 'ingreso', 'deposito', 'creditos', 'abonos'],
  debito: ['debito', 'cargo', 'debe', 'egreso', 'retiro', 'debitos', 'cargos'],
  nombre: ['nombre', 'cliente', 'name', 'beneficiario', 'ordenante', 'from', 'pagador'],
  banco: ['banco', 'bank', 'cuenta', 'forma de pago', 'metodo'],
  descripcion: ['descripcion', 'concepto', 'detalle', 'description', 'observacion', 'memo'],
  saldo: ['saldo', 'balance'],
};
const limpio = s => sinAcentos(s).toLowerCase().replace(/[^a-z0-9 .]/g, ' ').replace(/\s+/g, ' ').trim();

export function sugerirColumnas(encabezados, campos) {
  const res = {};
  const usados = new Set();
  for (const campo of campos) {
    const pistas = PISTAS[campo] || [campo];
    let idx = encabezados.findIndex((h, i) => !usados.has(i) && pistas.includes(limpio(h)));
    if (idx < 0) idx = encabezados.findIndex((h, i) => !usados.has(i) && pistas.some(p => limpio(h).includes(p)));
    if (idx >= 0) { res[campo] = idx; usados.add(idx); }
  }
  return res;
}

/** Busca la fila de encabezados: la primera (en las 30 primeras) con 3+ celdas de texto y una que parezca fecha. */
export function filaEncabezado(filas) {
  for (let i = 0; i < Math.min(filas.length, 30); i++) {
    const f = filas[i] || [];
    const textos = f.filter(c => typeof c === 'string' && c.trim() && leerMonto(c) === null);
    if (textos.length >= 3 && f.some(c => PISTAS.fecha.some(p => limpio(c).includes(p)))) return i;
  }
  return 0;
}

/**
 * Convierte filas crudas en partidas segun el mapa de columnas.
 * tipo 'libro': fecha, referencia, monto, nombre, banco.
 * tipo 'banco': fecha, referencia, descripcion y monto con signo O credito/debito (credito +, debito -).
 * Devuelve { ok:[...], errores:[{fila, motivo}] }. Las filas totalmente vacias se ignoran.
 */
export function armarPartidas(filas, mapa, tipo, bancoFijo = '') {
  const ok = [], errores = [];
  const celda = (f, campo) => (mapa[campo] === undefined || mapa[campo] === '' ? '' : f[mapa[campo]]);
  filas.forEach((f, i) => {
    if (!f || f.every(c => String(c ?? '').trim() === '')) return;
    const fecha = leerFecha(celda(f, 'fecha'));
    let monto;
    if (tipo === 'banco' && (mapa.credito !== undefined || mapa.debito !== undefined) && (mapa.monto === undefined || mapa.monto === '')) {
      const c = leerMonto(celda(f, 'credito')) || 0, d = leerMonto(celda(f, 'debito')) || 0;
      monto = (c !== 0 || d !== 0) ? Math.round((Math.abs(c) - Math.abs(d)) * 100) / 100 : null;
    } else monto = leerMonto(celda(f, 'monto'));
    if (!fecha) { errores.push({ fila: i + 1, motivo: 'fecha no valida: ' + String(celda(f, 'fecha') ?? '').slice(0, 30) }); return; }
    if (monto === null || monto === 0) { errores.push({ fila: i + 1, motivo: 'sin monto' }); return; }
    const referencia = String(celda(f, 'referencia') ?? '').trim().slice(0, 80);
    const p = { fecha, referencia, monto };
    if (tipo === 'libro') {
      p.nombre = String(celda(f, 'nombre') ?? '').trim().slice(0, 120);
      p.banco = String(celda(f, 'banco') ?? '').trim().slice(0, 60) || bancoFijo;
    } else {
      p.descripcion = String(celda(f, 'descripcion') ?? '').trim().slice(0, 200);
      const saldo = leerMonto(celda(f, 'saldo'));
      if (saldo !== null) p.saldo = saldo; // solo para revisar el cuadre; no se guarda
    }
    ok.push(p);
  });
  return { ok, errores };
}

// ------------------------------------------------------------ estados de cuenta en PDF

const RE_FECHA_PDF = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\s+(.*)$/;
const RE_MONTO_PDF = /^-?\(?[\d.]{1,15},\d{2}\)?-?$|^-?[\d,]{1,15}\.\d{2}$/;

/**
 * Convierte las lineas de texto de un estado de cuenta en PDF en una tabla.
 * Toma las lineas que empiezan con una fecha y terminan en montos; el primer dato despues de la fecha es la
 * referencia si tiene digitos. Formato de Bancamiga (y la mayoria de bancos venezolanos):
 *   Fecha | Referencia | Descripcion | Debito | Credito | Saldo
 * Con 3 montos al final: Debito, Credito, Saldo. Con 2: Monto, Saldo. Con 1: Monto.
 * Devuelve { encabezados, filas, saldoInicial }.
 */
export function tablaDesdePdf(lineas) {
  let saldoInicial = null, nMontos = 0;
  const filas = [];
  for (const l of lineas) {
    const t = String(l).replace(/\s+/g, ' ').trim();
    const si = t.match(/saldo\s+(inicial|anterior)\s*:?\s*(-?[\d.,]+)/i);
    if (si && saldoInicial === null) saldoInicial = leerMonto(si[2]);
    const m = t.match(RE_FECHA_PDF);
    if (!m || !leerFecha(m[1])) continue;
    const partes = m[2].split(' ');
    const montos = [];
    while (partes.length && RE_MONTO_PDF.test(partes[partes.length - 1]) && montos.length < 3) montos.unshift(partes.pop());
    if (!montos.length) continue;
    const ref = partes.length > 1 && /\d/.test(partes[0]) ? partes.shift() : '';
    filas.push({ fecha: m[1], ref, desc: partes.join(' '), montos });
    nMontos = Math.max(nMontos, montos.length);
  }
  const nombres = nMontos >= 3 ? ['Débito', 'Crédito', 'Saldo'] : nMontos === 2 ? ['Monto', 'Saldo'] : ['Monto'];
  return {
    encabezados: ['Fecha', 'Referencia', 'Descripción', ...nombres],
    // Si una linea trae menos montos, se alinean a la derecha (el saldo siempre es el ultimo).
    filas: filas.map(f => [f.fecha, f.ref, f.desc, ...Array(nombres.length - f.montos.length).fill(''), ...f.montos]),
    saldoInicial,
  };
}

/**
 * Revisa que cada saldo = saldo anterior + monto. Si cuadra fila por fila, la lectura no perdio ni
 * cambio ningun movimiento. Devuelve { ok, filas_revisadas, primera_falla } o null si no hay saldos.
 */
export function revisarSaldos(partidas, saldoInicial) {
  const conSaldo = partidas.filter(p => typeof p.saldo === 'number');
  if (!conSaldo.length || conSaldo.length !== partidas.length) return null;
  let previo = saldoInicial ?? Math.round((partidas[0].saldo - partidas[0].monto) * 100) / 100;
  for (let i = 0; i < partidas.length; i++) {
    const esperado = Math.round((previo + partidas[i].monto) * 100) / 100;
    if (Math.abs(esperado - partidas[i].saldo) > 0.005) return { ok: false, filas_revisadas: i, primera_falla: { fila: i + 1, esperado, saldo: partidas[i].saldo } };
    previo = partidas[i].saldo;
  }
  return { ok: true, filas_revisadas: partidas.length, saldo_final: previo };
}

/**
 * Arma lineas de texto con las piezas que entrega pdf.js (cada una con su posicion x, y).
 * Piezas con la misma altura (±2 pt) forman una linea; se ordenan de izquierda a derecha.
 */
export function lineasDesdePiezas(piezas) {
  const filas = [];
  for (const p of piezas) {
    const s = String(p.str || '').trim();
    if (!s) continue;
    const x = p.transform[4], y = p.transform[5];
    let f = filas.find(r => Math.abs(r.y - y) <= 2);
    if (!f) filas.push(f = { y, partes: [] });
    f.partes.push({ x, s });
  }
  return filas.sort((a, b) => b.y - a.y).map(f => f.partes.sort((a, b) => a.x - b.x).map(p => p.s).join(' '));
}
