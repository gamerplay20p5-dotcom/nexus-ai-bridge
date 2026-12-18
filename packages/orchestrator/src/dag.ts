import type { ProviderId, RunLimits, TeamRole } from '@nexus/contracts';

export type PlanTask = { key: string; title: string; roleId: string; permissions: 'read' | 'write'; dependsOn: string[]; heavy?: boolean };
export type PlanContext = {
  roles: Map<string, TeamRole>;
  limits: RunLimits;
  mode: 'compare' | 'team';
  /** Provedores com adaptador disponível (autorização). Se omitido, não verifica. */
  availableProviders?: Set<ProviderId>;
  maxFanOut?: number;
};
export type PlanValidation = { ok: boolean; errors: string[] };

export const MAX_FAN_OUT = 4;

/** Validador DETERMINÍSTICO do DAG: sem IA, sem I/O. Mesma entrada → mesma saída. */
export function validatePlan(tasks: PlanTask[], ctx: PlanContext): PlanValidation {
  const errors: string[] = [];
  const keys = new Set<string>();
  const byKey = new Map<string, PlanTask>();
  for (const t of tasks) {
    if (!t.key) errors.push('tarefa sem chave');
    if (keys.has(t.key)) errors.push(`chave duplicada: ${t.key}`);
    keys.add(t.key); byKey.set(t.key, t);
  }
  if (tasks.length === 0) errors.push('plano vazio');
  if (tasks.length > ctx.limits.maxTasks) errors.push(`orçamento excedido: ${tasks.length} tarefas > maxTasks=${ctx.limits.maxTasks}`);

  const fan = new Map<string, number>();
  for (const t of tasks) {
    for (const d of t.dependsOn) {
      if (d === t.key) errors.push(`tarefa ${t.key} depende de si mesma`);
      else if (!keys.has(d)) errors.push(`dependência inexistente: ${t.key} -> ${d}`);
      fan.set(d, (fan.get(d) ?? 0) + 1);
    }
    const role = ctx.roles.get(t.roleId);
    if (!role) { errors.push(`papel inexistente: ${t.roleId} (tarefa ${t.key})`); continue; }
    if (t.permissions === 'write' && role.permissions !== 'write') errors.push(`papel ${role.id} não tem permissão de escrita (tarefa ${t.key})`);
    if (ctx.mode === 'compare' && t.permissions !== 'read') errors.push(`modo compare é somente leitura (tarefa ${t.key})`);
    if (ctx.availableProviders && !ctx.availableProviders.has(role.provider)) errors.push(`provedor sem adaptador autorizado: ${role.provider} (tarefa ${t.key})`);
  }
  const maxFan = ctx.maxFanOut ?? MAX_FAN_OUT;
  for (const [k, n] of fan) if (n > maxFan) errors.push(`fan-out excessivo: ${k} tem ${n} dependentes (> ${maxFan})`);
  if (ctx.mode === 'compare' && tasks.some((t) => t.dependsOn.length)) errors.push('modo compare exige tarefas independentes');

  // Ciclos (Kahn) — só se as dependências são consistentes
  if (!errors.some((e) => e.startsWith('dependência inexistente'))) {
    const indeg = new Map<string, number>(tasks.map((t) => [t.key, t.dependsOn.length]));
    const q = tasks.filter((t) => t.dependsOn.length === 0).map((t) => t.key);
    const children = new Map<string, string[]>();
    for (const t of tasks) for (const d of t.dependsOn) children.set(d, [...(children.get(d) ?? []), t.key]);
    let seen = 0;
    while (q.length) {
      const k = q.shift()!; seen++;
      for (const c of children.get(k) ?? []) { indeg.set(c, indeg.get(c)! - 1); if (indeg.get(c) === 0) q.push(c); }
    }
    if (seen !== tasks.length) errors.push('ciclo detectado no grafo de dependências');
    else {
      // Escrita: no máximo 1 por vez no projeto => tarefas de escrita precisam estar encadeadas por dependência.
      const reach = (from: string): Set<string> => {
        const out = new Set<string>(); const st = [from];
        while (st.length) for (const d of byKey.get(st.pop()!)?.dependsOn ?? []) if (!out.has(d)) { out.add(d); st.push(d); }
        return out;
      };
      const writers = tasks.filter((t) => t.permissions === 'write');
      for (let i = 0; i < writers.length; i++) for (let j = i + 1; j < writers.length; j++) {
        const a = writers[i]!, b = writers[j]!;
        if (!reach(a.key).has(b.key) && !reach(b.key).has(a.key)) errors.push(`escritas concorrentes no mesmo projeto: ${a.key} e ${b.key} (encadeie por dependência)`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
