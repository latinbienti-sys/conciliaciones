import assert from 'node:assert/strict';
import { leerMonto, leerFecha, refNorm, refCoincide, bancoClave, conciliar, armarPartidas, sugerirColumnas, filaEncabezado } from '../public/normalizar.js';

let n = 0;
const t = (nombre, fn) => { fn(); n++; };

t('montos', () => {
  assert.equal(leerMonto('1.234,56'), 1234.56);
  assert.equal(leerMonto('1,234.56'), 1234.56);
  assert.equal(leerMonto('Bs. 12.500,00'), 12500);
  assert.equal(leerMonto('1.234'), 1234);
  assert.equal(leerMonto('1.234.567'), 1234567);
  assert.equal(leerMonto('150.5'), 150.5);
  assert.equal(leerMonto('25,5'), 25.5);
  assert.equal(leerMonto('(150,00)'), -150);
  assert.equal(leerMonto('-80'), -80);
  assert.equal(leerMonto(99.999), 100);
  assert.equal(leerMonto(''), null);
  assert.equal(leerMonto('abc'), null);
});

t('fechas', () => {
  assert.equal(leerFecha('05/12/2026'), '2026-12-05');
  assert.equal(leerFecha('5-12-26'), '2026-12-05');
  assert.equal(leerFecha('2026-12-05'), '2026-12-05');
  assert.equal(leerFecha(46361), '2026-12-05');
  assert.equal(leerFecha('31/02/2026'), null);
  assert.equal(leerFecha('hola'), null);
});

t('referencias y bancos', () => {
  assert.equal(refNorm('Ref: 000123456'), '123456');
  assert.ok(refCoincide('98765432', '5432'));
  assert.ok(!refCoincide('98765432', '432'));
  assert.ok(!refCoincide('', '1234'));
  assert.equal(bancoClave('BBVA Provincial'), 'provincial');
  assert.equal(bancoClave('Banco de Venezuela'), 'venezuela');
  assert.equal(bancoClave('ZELLE'), 'zelle');
  assert.equal(bancoClave('Bancamiga'), 'bancamiga');
  assert.equal(bancoClave(''), '');
});

t('conciliar: referencia, monto+fecha y ambiguos', () => {
  const libro = [
    { id: 1, fecha: '2026-12-01', ref: '12345678', monto: 100, banco: 'provincial' },
    { id: 2, fecha: '2026-12-02', ref: '', monto: 250, banco: 'banesco' },
    { id: 3, fecha: '2026-12-03', ref: '', monto: 50, banco: 'zelle' },     // dos depositos iguales: no adivina
    { id: 4, fecha: '2026-12-03', ref: '999', monto: 70, banco: 'provincial' }, // nadie con quien cruzar
    { id: 5, fecha: '2026-12-01', ref: '5555', monto: 100, banco: 'banesco' },  // otro banco: no cruza con 11
  ];
  const banco = [
    { id: 10, fecha: '2026-12-02', ref: '5678', monto: 100, banco: 'provincial' },
    { id: 11, fecha: '2026-12-01', ref: '5555', monto: 100, banco: 'mercantil' },
    { id: 12, fecha: '2026-12-04', ref: '777', monto: 250, banco: 'banesco' },
    { id: 13, fecha: '2026-12-03', ref: '', monto: 50, banco: 'zelle' },
    { id: 14, fecha: '2026-12-04', ref: '', monto: 50, banco: 'zelle' },
  ];
  const p = conciliar(libro, banco);
  assert.deepEqual(p, [
    { libro: 1, banco: 10, metodo: 'referencia' },
    { libro: 2, banco: 12, metodo: 'monto_fecha' },
  ]);
});

t('armar partidas de banco con credito/debito', () => {
  const filas = [['01/12/2026', '0001234', 'PAGO MOVIL', '1.500,00', ''], ['02/12/2026', '55', 'COMISION', '', '12,50'], [], ['x', '', '', '5', '']];
  const r = armarPartidas(filas, { fecha: 0, referencia: 1, descripcion: 2, credito: 3, debito: 4 }, 'banco');
  assert.equal(r.ok.length, 2);
  assert.equal(r.ok[0].monto, 1500);
  assert.equal(r.ok[1].monto, -12.5);
  assert.equal(r.errores.length, 1);
});

t('sugerir columnas y encabezado', () => {
  const filas = [['Estado de cuenta'], [], ['Fecha', 'Referencia', 'Concepto', 'Cargo', 'Abono', 'Saldo'], ['01/12/2026', '1', 'x', '', '10', '10']];
  const h = filaEncabezado(filas);
  assert.equal(h, 2);
  const m = sugerirColumnas(filas[h], ['fecha', 'referencia', 'descripcion', 'monto', 'credito', 'debito']);
  assert.deepEqual(m, { fecha: 0, referencia: 1, descripcion: 2, credito: 4, debito: 3 });
  const l = sugerirColumnas(['Fecha', 'Referencia', 'Monto', 'Nombre', 'Banco'], ['fecha', 'referencia', 'monto', 'nombre', 'banco']);
  assert.deepEqual(l, { fecha: 0, referencia: 1, monto: 2, nombre: 3, banco: 4 });
});

console.log(`ok: ${n} grupos de pruebas`);
