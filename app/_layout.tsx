import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import { SQLiteProvider } from "expo-sqlite";

import { initializePublicDatabase } from "../src/application/initializePublicDatabase";

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    FiraCodeDesktop_400Regular: require("../assets/fonts/FiraCode-Regular.ttf"),
    FiraCodeDesktop_500Medium: require("../assets/fonts/FiraCode-Medium.ttf"),
    FiraCodeDesktop_600SemiBold: require("../assets/fonts/FiraCode-SemiBold.ttf"),
    RecursiveBody_400Regular: require("../assets/fonts/RecursiveBody-Regular.ttf"),
    RecursiveBody_500Medium: require("../assets/fonts/RecursiveBody-Medium.ttf"),
    RecursiveBody_600SemiBold: require("../assets/fonts/RecursiveBody-SemiBold.ttf"),
    RecursiveBody_700Bold: require("../assets/fonts/RecursiveBody-Bold.ttf"),
    RecursiveHeading_600SemiBold: require("../assets/fonts/RecursiveHeading-SemiBold.ttf"),
    RecursiveHeading_700Bold: require("../assets/fonts/RecursiveHeading-Bold.ttf"),
  });

  if (fontError) throw fontError;
  if (!fontsLoaded) return null;

  return (
    <SQLiteProvider
      databaseName="wren-public.db"
      onInit={initializePublicDatabase}
    >
      <Stack
        screenOptions={{
          animation: "default",
          contentStyle: { backgroundColor: "#070907" },
          headerShown: false,
        }}
      />
    </SQLiteProvider>
  );
}
