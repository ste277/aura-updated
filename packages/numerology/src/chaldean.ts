/**
 * AURA-NUM-02 -- Chaldean name enumeration.
 *
 * Two independently identified aggregation conventions. Neither is presented
 * as the historically authoritative method; callers must choose one.
 *
 * DIRECT:    sum every letter value -> compound total -> digital root.
 * COMPONENT: total each component -> reduce each -> sum reduced values ->
 *            digital root.
 */
import { NumerologyInputError } from './errors';
import { reduceToDigitalRoot, reductionSteps, sumSteps } from './core';
import { enumerateComponents, letterExpression, normalizeName, type EnumeratedComponent } from './names';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { CalculationStep, Reduction, ReducedNumerologyResult } from './types';

export type ChaldeanAggregation = 'DIRECT' | 'COMPONENT';

export interface ChaldeanComponentTrace extends EnumeratedComponent {
  reduction: Reduction;
}

export interface ChaldeanNameIntermediate {
  aggregation: ChaldeanAggregation;
  components: ChaldeanComponentTrace[];
  /** Sum of every letter value (identical for both aggregations; informational for COMPONENT). */
  letterTotal: number;
}

export type ChaldeanNameResult = ReducedNumerologyResult<string, string, ChaldeanNameIntermediate>;

export function calculateChaldeanName(name: string, aggregation: ChaldeanAggregation): ChaldeanNameResult {
  if (aggregation !== 'DIRECT' && aggregation !== 'COMPONENT') {
    // Explicit: no default aggregation.
    throw new NumerologyInputError('INVALID_METHOD', 'aggregation must be DIRECT or COMPONENT', {
      aggregation,
    });
  }
  const normalized = normalizeName(name);
  const enumerated = enumerateComponents(normalized, 'CHALDEAN');
  const components: ChaldeanComponentTrace[] = enumerated.map((c) => ({
    ...c,
    reduction: reduceToDigitalRoot(c.total),
  }));
  const letterTotal = components.reduce((a, c) => a + c.total, 0);

  const steps: CalculationStep[] = components.map((c) =>
    sumSteps(`Letters of ${c.component} (${letterExpression(c.letterValues)})`, c.letterValues.map((v) => v.value), c.total),
  );

  let reduction: Reduction;
  if (aggregation === 'DIRECT') {
    if (components.length > 1) {
      steps.push(sumSteps('Sum all components', components.map((c) => c.total), letterTotal));
    }
    reduction = reduceToDigitalRoot(letterTotal);
  } else {
    for (const c of components) steps.push(...reductionSteps(c.reduction, `Reduce ${c.component}`));
    const reducedSum = components.reduce((a, c) => a + c.reduction.reducedValue, 0);
    steps.push(sumSteps('Sum reduced components', components.map((c) => c.reduction.reducedValue), reducedSum));
    reduction = reduceToDigitalRoot(reducedSum);
  }
  steps.push(...reductionSteps(reduction));

  return {
    methodId: aggregation === 'DIRECT' ? METHOD_IDS.CHALDEAN_DIRECT : METHOD_IDS.CHALDEAN_COMPONENT,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'CHALDEAN',
    input: normalized.original,
    normalizedInput: normalized.normalized,
    intermediate: { aggregation, components, letterTotal },
    ...reduction,
    steps,
    warnings: normalized.warnings,
  };
}
