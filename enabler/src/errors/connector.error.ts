export class ConnectorError extends Error {
  public code: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "ConnectorError";
    this.code = code || "";
  }
}
