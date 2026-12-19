import { cva } from "class-variance-authority";

// Apply the shadcn button styles directly to links so they retain native navigation.
export const buttonVariants = cva(
	"focus-visible:outline-primary inline-flex items-center justify-center rounded-lg px-4 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
	{
		variants: {
			variant: {
				default:
					"bg-primary text-primary-foreground hover:bg-primary/90 gap-2 py-3",
				navigation:
					"text-navigation-foreground focus-visible:outline-navigation-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground flex-1 flex-col gap-1 py-2 hover:bg-white/10 sm:flex-row sm:gap-2 sm:py-3",
				link: "text-primary underline-offset-4 hover:underline",
			},
		},
		defaultVariants: { variant: "default" },
	}
);
