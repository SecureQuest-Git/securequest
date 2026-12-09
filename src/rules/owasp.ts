export const OWASP = {
	brokenAccessControl: 'A01:2025 Broken Access Control',
	securityMisconfiguration: 'A02:2025 Security Misconfiguration',
	supplyChain: 'A03:2025 Software Supply Chain Failures',
	cryptographicFailures: 'A04:2025 Cryptographic Failures',
	injection: 'A05:2025 Injection',
	insecureDesign: 'A06:2025 Insecure Design',
	authenticationFailures: 'A07:2025 Authentication Failures',
	integrityFailures: 'A08:2025 Software or Data Integrity Failures',
	loggingFailures: 'A09:2025 Security Logging and Alerting Failures',
	exceptionalConditions: 'A10:2025 Mishandling of Exceptional Conditions',
} as const;

export function getOwaspUrl(category: string | undefined): string | undefined {
	const match = category?.match(/^(A\d{2}):2025\s+(.+)$/);
	return match
		? `https://top10.owasp.org/2025/${match[1]}_2025-${match[2].replace(/\s+/g, '_')}/`
		: undefined;
}
