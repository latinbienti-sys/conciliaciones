/**
 * Accesos de Conciliaciones. Se entra desde el portal (portal-latinbien) con el usuario de Odoo;
 * el portal decide quien ve el tablero (soloCorreos de 'lb-conciliaciones') y aqui se decide que puede hacer.
 *
 *   admin    = todo, incluido renombrar o agregar empresas.
 *   operador = carga archivos, concilia, cruza a mano y marca verificados.
 *   consulta = solo ve y exporta.
 *
 * Quien no este aqui no entra aunque el portal lo deje pasar. Mantener la misma lista en el portal.
 */
export const USUARIOS = {
  'latinbienti@latinbien.com': 'admin',
  'yarley@latinbien.com': 'admin',
  'presidencia@latinbien.com': 'consulta',
  'vicepresidencia@latinbien.com': 'consulta',
};

export const PORTAL = 'https://portal-latinbien.latinbien-membresia.workers.dev';
export const TABLERO_ID = 'lb-conciliaciones';

// Llave PUBLICA del portal: solo sirve para comprobar pases, no para crearlos (misma que usa Cobranza).
export const PORTAL_PUBLICA = { kty: 'EC', crv: 'P-256', x: 'Rm-Ve7gL83PQJUQe0kPq1E6ugtsxa22QpHlOVMbQN7M', y: 'y8kajmHTOdoY75RM1B9BQ0LS9jBhBFHpJWlh-QxP078' };

export const rolDe = email => USUARIOS[String(email || '').trim().toLowerCase()] || null;
