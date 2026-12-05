// Automatizări cu imprimanta Bambu. Logica stă în funcția din Supabase (rulează și pe server, la 5 minute);
// site-ul o folosește doar dacă funcția instalată e o versiune mai veche.
export {
  BAMBU_DONE, colorName, describeComps, findOrderFor, orderToStart, pendingPrints, planPrint, resolveFilament, titleMatches,
} from '../../supabase/functions/bambu/index';
export type { PrintPlan } from '../../supabase/functions/bambu/index';
