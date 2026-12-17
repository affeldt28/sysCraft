import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { createProject, getProjects } from '@/lib/projects.functions';
import { unwrap } from '@/lib/providers';
import { m } from '@/paraglide/messages';

export function DeploymentProjectPicker({
	value,
	onChange,
	serverId,
}: {
	value: string;
	onChange: (id: string) => void;
	serverId: string;
}) {
	const cache = useQueryClient();
	const projects = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
	});
	const [open, setOpen] = useState(false);
	const [name, setName] = useState('');
	const create = useMutation({
		mutationFn: async () =>
			unwrap(await createProject({ data: { name: name.trim(), description: '', serverId } })),
		onSuccess: (project) => {
			void cache.invalidateQueries({ queryKey: ['projects'] });
			onChange(project.id);
			setOpen(false);
		},
	});

	return (
		<div className="space-y-2">
			<FieldGroup asChild>
				<label>
					<span>{m.project_picker_label()}</span>
					<SearchableSelect
						aria-label={m.project_picker_label()}
						value={value}
						onChange={(event) => onChange(event.target.value)}
					>
						<option value="">{m.project_picker_standalone()}</option>
						{projects.data?.map((project) => (
							<option key={project.id} value={project.id}>
								{project.name}
							</option>
						))}
					</SearchableSelect>
				</label>
			</FieldGroup>
			{projects.error && <FieldError>{projects.error.message}</FieldError>}
			<Dialog
				open={open}
				onOpenChange={(next) => {
					if (create.isPending) return;
					if (next) {
						setName('');
						create.reset();
					}
					setOpen(next);
				}}
			>
				<DialogPrimitive.Trigger asChild>
					<Button type="button" variant="outline" disabled={!serverId}>
						{m.project_picker_new()}
					</Button>
				</DialogPrimitive.Trigger>
				{!serverId && (
					<p className="text-sm text-muted-foreground">
						{m.project_picker_select_server()}
					</p>
				)}
				<DialogContent>
					<DialogTitle className="font-heading text-lg font-semibold">
						{m.project_picker_create_title()}
					</DialogTitle>
					<DialogDescription className="mt-1 text-sm text-muted-foreground">
						{m.project_picker_create_desc()}
					</DialogDescription>
					<form
						className="mt-4 space-y-4"
						onSubmit={(event) => {
							event.preventDefault();
							event.stopPropagation();
							if (name.trim() && serverId && !create.isPending) create.mutate();
						}}
					>
						<FieldGroup asChild>
							<label>
								<span>{m.project_picker_name()}</span>
								<Input
									required
									maxLength={100}
									value={name}
									onChange={(event) => setName(event.target.value)}
									disabled={create.isPending}
								/>
							</label>
						</FieldGroup>
						{create.error && <FieldError>{create.error.message}</FieldError>}
						<Button
							type="submit"
							disabled={!name.trim() || !serverId || create.isPending}
						>
							{create.isPending
								? m.project_picker_creating()
								: m.project_picker_create_title()}
						</Button>
					</form>
				</DialogContent>
			</Dialog>
		</div>
	);
}
