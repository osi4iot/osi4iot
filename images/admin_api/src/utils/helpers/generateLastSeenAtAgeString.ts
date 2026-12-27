const generateLastSeenAtAgeString = (lastSeenAtAge: string | null): string => {
	if (!lastSeenAtAge) return ""; // (a user that has never entered)
	const objectArray = Object.entries(lastSeenAtAge);
	let lastSeenAtAgeString = "";
	objectArray.forEach(([key, value]) => {
		if (key === "milliseconds") {
			key = "ms";
		} else key = key.slice(0, 1);
		lastSeenAtAgeString = `${lastSeenAtAgeString}${value}${key} `
	});
	return lastSeenAtAgeString.slice(0, -1);
}

export default generateLastSeenAtAgeString;