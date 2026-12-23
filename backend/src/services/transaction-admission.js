'use strict';

// Pool timeouts and interactive transaction expiry can share a Prisma
// code. Only a callback that never started is safe to acquire again.
class TransactionAdmissionError extends Error {
  constructor() {
    super('Transaction admission unavailable');
    this.name = 'TransactionAdmissionError';
  }
}

async function admittedTransaction(db, work, options) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let entered = false;
    let expired = false;
    try {
      const settings = typeof options === 'function' ? options() : options;
      return await db.$transaction(tx => {
        if (entered || expired) throw new TransactionAdmissionError();
        entered = true;
        return work(tx);
      }, settings);
    } catch (error) {
      if (entered || (error?.code !== 'P2024' && error?.code !== 'P2028')) throw error;
    } finally {
      expired = true;
    }
  }
  throw new TransactionAdmissionError();
}

module.exports = { admittedTransaction, TransactionAdmissionError };
