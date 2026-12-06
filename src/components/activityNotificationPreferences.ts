import AsyncStorage from "@react-native-async-storage/async-storage";

import { createActivityNotificationPreferencesStore } from "../adapters/asyncStorage/notificationPreferences";

export const activityNotificationPreferences =
  createActivityNotificationPreferencesStore(AsyncStorage);
