/**
 * Convert a commercetools centAmount to the hundredths-of-major-unit amount Ingrid's
 * checkout API always expects, regardless of the currency's real fraction digits
 * (e.g. ISK has fractionDigits 0, so 9.000 kr / centAmount 9000 must be sent as 900000).
 *
 * @param centAmount - commercetools centAmount (10^-fractionDigits of the major unit)
 * @param fractionDigits - the currency's fractionDigits, as found on the CentPrecisionMoney object
 *
 * @returns the amount in Ingrid's fixed-hundredths convention, rounded to an integer
 */
export const convertCentAmountToIngridAmount = (
  centAmount: number,
  fractionDigits: number
): number => Math.round(centAmount * 10 ** (2 - fractionDigits));
