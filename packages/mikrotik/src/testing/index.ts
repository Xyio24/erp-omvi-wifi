/**
 * Perlengkapan tes "@omvi/mikrotik/testing": simulator RouterOS & sertifikat TLS sementara.
 * Jangan dipakai di kode produksi.
 */
export {
  RouterOsSimulator,
  SIMULATOR_DEFAULT_USER,
  type ReceivedSentence,
  type RouterOsSimulatorOptions,
  type SimulatorItem,
  type SimulatorSession,
  type SimulatorUser,
  type TrafficRates,
} from "./simulator";
export { createTestCertificate, type TestCertificate, type TestCertificateOptions } from "./certificate";
