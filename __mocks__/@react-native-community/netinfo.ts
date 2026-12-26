export default {
  fetch: jest.fn().mockResolvedValue({ type: "wifi", isConnected: true, isInternetReachable: true, details: {} }),
};
