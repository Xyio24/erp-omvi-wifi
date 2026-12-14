/**
 * @omvi/zte/testing: simulator OLT ZTE (telnet/SSH di 127.0.0.1) dan contoh output CLI fiktif
 * untuk tes. Jangan di-import dari kode produksi.
 */
export {
  SIM_BAD_LOGIN,
  SIM_INVALID_INPUT,
  SIM_NO_INFORMATION,
  SIM_ONU_INDEX_USED,
  SIM_ONU_NOT_EXIST,
  SIM_SN_REGISTERED,
  ZteOltSimulator,
  type SimulatedOnu,
  type SimulatedOnuHistory,
  type SimulatedOnuInit,
  type SimulatedUncfgOnu,
  type SimulatorFault,
  type ZteSimulatorOptions,
} from "./simulator";
export * from "./fixtures";
