// Función única de Vercel: vercel.json reescribe /api/* hacia acá.
import { route } from './_lib/router.js';

export const GET = route;
export const POST = route;
export const PUT = route;
export const OPTIONS = route;
